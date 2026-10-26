import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { ToolRegistry, ToolExecutor } from "@anypal/agent-host";
import { parsePluginManifest } from "@anypal/plugin-host";
import {
  hostCompatibilityIssues,
  samePluginApproval,
  type PluginManifest,
  type ConfigurationScope,
} from "@anypal/contracts";
import { builtinConnectors } from "../src/main/connectors/connector-catalog";
import { connectorInstanceLabels } from "../src/renderer/src/features/settings/connectors/instance-names";
import { ConnectorService } from "../src/main/connectors/connector-service";
import { ConnectorStore } from "../src/main/connectors/connector-store";
import { PluginConfigStore } from "../src/main/plugins/plugin-config-store";
import { McpService } from "../src/main/mcp/mcp-service";

const plugin = (extra: Partial<PluginManifest> = {}) =>
  parsePluginManifest({
    id: "example.connectors",
    apiVersion: 1,
    name: "Service pack",
    version: "1.0.0",
    main: "index.js",
    permissions: ["pal.network.fetch"],
    ...extra,
  });
const tool = (id: string) => ({
  id,
  title: id,
  description: "Local operation",
  inputSchema: { type: "object" },
  requiredPermissions: [],
});
const context = (sessionId: string) => ({
  projectId: "independent",
  sessionId,
  runId: "test",
  signal: new AbortController().signal,
});

async function fixture(manifests: PluginManifest[] = []) {
  const root = await mkdtemp(join(tmpdir(), "pal-connectors-"));
  const registry = new ToolRegistry();
  const config = new PluginConfigStore(join(root, "config.yml"), () => {
    throw new Error("No plugin parameters");
  });
  await config.initialize();
  const mcp = new McpService(registry, config);
  const codec = {
    encrypt: (value: string) => Buffer.from(value).toString("base64"),
    decrypt: (value: string) => Buffer.from(value, "base64").toString(),
  };
  const store = new ConnectorStore(join(root, "connectors.json"), codec);
  const sources = manifests.map((manifest) => ({
    manifest,
    active: true,
    granted: true,
  }));
  const disabled = new Set<string>();
  const connectors = new ConnectorService(store, mcp, config, registry, {
    sources: () => sources,
    source: (id) => sources.find((source) => source.manifest.id === id),
    available: (id, scope) =>
      !disabled.has(`${id}:${scope.sessionId ?? "global"}`),
  });
  await connectors.initialize();
  return {
    root,
    registry,
    config,
    mcp,
    store,
    codec,
    sources,
    disabled,
    connectors,
    async close() {
      await mcp.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

async function remote() {
  const authorization: string[] = [];
  const server = createServer(async (req, res) => {
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    authorization.push(String(req.headers.authorization ?? ""));
    let body = "";
    for await (const part of req) body += part;
    const request = JSON.parse(body);
    if (request.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    const result =
      request.method === "initialize"
        ? {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "fixture", version: "1" },
          }
        : request.method === "tools/list"
          ? {
              tools: [
                {
                  name: "search",
                  inputSchema: {
                    $schema: "https://json-schema.org/draft/2020-12/schema",
                    type: "object",
                    unevaluatedProperties: false,
                  },
                },
              ],
            }
          : { content: [{ type: "text", text: "Service result" }] };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`;
  const manifest = plugin({
    connectors: [
      {
        id: "docs",
        name: "Docs",
        description: "Private documents",
        fields: [
          {
            id: "token",
            title: "Token",
            secret: true,
            required: true,
            target: {
              type: "header",
              name: "Authorization",
              prefix: "Bearer ",
            },
          },
        ],
        connection: { type: "mcp", config: { transport: "http", url } },
      },
    ],
  });
  return {
    manifest,
    authorization,
    url,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe("host connectors", () => {
  it("keeps catalog definitions separate from multiple encrypted account instances and legacy MCP", async () => {
    const f = await fixture();
    try {
      expect(
        f.connectors
          .catalog()
          .filter((entry) => entry.source.kind === "builtin").length,
      ).toBeGreaterThan(2);
      expect(await f.connectors.list()).toEqual([]);
      const a = await f.connectors.create({
        definitionId: "builtin:tencent-docs",
        name: "Work docs",
        values: { token: "private-account-alpha" },
      });
      const b = await f.connectors.create({
        definitionId: "builtin:tencent-docs",
        name: "Personal docs",
        values: { token: "private-account-beta" },
      });
      await f.mcp.save({
        id: "old-mcp",
        name: "Existing custom",
        url: "https://example.com/mcp",
      });
      const rows = await f.connectors.list();
      expect(a).not.toBe(b);
      expect(rows).toHaveLength(3);
      expect(rows.find((row) => row.id === a)).toMatchObject({
        source: { kind: "builtin" },
        configuredFields: ["token"],
        fieldValues: {},
        enabled: false,
      });
      expect(rows.find((row) => row.id === "old-mcp")).toMatchObject({
        source: { kind: "custom" },
      });
      expect(JSON.stringify(rows)).not.toContain("private-account");
      expect(JSON.stringify(await f.mcp.listCustom())).not.toContain(
        "private-account",
      );
      const modelStatuses = await f.mcp.listForTools();
      expect(modelStatuses.find((row) => row.id === a)).toMatchObject({
        name: "Work docs",
        state: "disconnected",
        enabled: false,
      });
      expect(JSON.stringify(modelStatuses)).not.toContain("private-account");
      expect(modelStatuses.find((row) => row.id === a)).not.toHaveProperty(
        "headers",
      );
      expect(
        await readFile(join(f.root, "connectors.json"), "utf8"),
      ).not.toContain("private-account");
      expect(await readFile(join(f.root, "config.yml"), "utf8")).not.toContain(
        "private-account",
      );
      const reopened = new ConnectorStore(
        join(f.root, "connectors.json"),
        f.codec,
      );
      await reopened.initialize();
      expect(reopened.values(reopened.get(a)!)).toEqual({
        token: "private-account-alpha",
      });
      await f.connectors.update({ id: a, name: "Renamed" });
      expect(f.store.values(f.store.get(a)!)).toEqual({
        token: "private-account-alpha",
      });
      await f.connectors.remove(a);
      expect(f.store.get(a)).toBeUndefined();
      expect(f.store.get(b)).toBeDefined();
    } finally {
      await f.close();
    }
  });

  it("injects credentials only into MCP execution and rechecks project/session availability", async () => {
    const r = await remote();
    const f = await fixture([r.manifest]);
    try {
      const a: ConfigurationScope = {
        projectId: "independent",
        sessionId: "a",
      };
      const b: ConfigurationScope = {
        projectId: "independent",
        sessionId: "b",
      };
      await f.config.refresh(a.projectId, a.sessionId);
      await f.config.refresh(b.projectId, b.sessionId);
      const id = await f.connectors.create({
        definitionId: "example.connectors:docs",
        name: "Workspace",
        values: { token: "execution-secret" },
      });
      await f.connectors.connect(id, a);
      const executor = new ToolExecutor(
        f.registry,
        async () => true,
        new Set(["pal.network.fetch"]),
      );
      expect(executor.definitions(context("a"))).toHaveLength(1);
      expect(executor.definitions(context("b"))).toHaveLength(0);
      expect(await f.connectors.runtimeMcpServers(b)).toEqual([]);
      const name = f.registry.entries()[0]!.contribution.definition.id;
      // Labels are metadata; a project-only connection must not fall back to its hash
      // merely because the label is resolved outside an execution context.
      expect(executor.title(name)).toBe("Workspace / search");
      expect(
        await executor.execute({ id: "call", name, input: {} }, context("a")),
      ).toContain("Service result");
      expect(r.authorization).toContain("Bearer execution-secret");
      expect(JSON.stringify(await f.connectors.list(a))).not.toContain(
        "execution-secret",
      );
      f.disabled.add("example.connectors:a");
      expect(await f.connectors.runtimeMcpServers(a)).toEqual([]);
      expect(executor.definitions(context("a"))).toHaveLength(0);
      expect(
        (await f.connectors.list(a)).find((row) => row.id === id)?.state,
      ).toBe("unavailable");
      f.disabled.clear();
      await f.connectors.connect(id);
      await f.connectors.disconnect(id, a);
      expect(executor.definitions(context("a"))).toHaveLength(0);
      expect(executor.definitions(context("b"))).toHaveLength(1);
      await f.connectors.setEnabled(id, null, a);
      expect(executor.definitions(context("a"))).toHaveLength(1);
      await f.connectors.update({
        id,
        name: "Workspace",
        values: { token: "rotated-secret" },
      });
      expect(r.authorization).toContain("Bearer rotated-secret");
      f.sources.length = 0;
      await f.mcp.refreshConfiguration();
      expect(f.registry.entries()).toHaveLength(0);
      expect(
        (await f.connectors.list(a)).find((row) => row.id === id)?.state,
      ).toBe("unavailable");
      await f.connectors.remove(id);
      expect(await f.connectors.list(a)).toEqual([]);
    } finally {
      await f.close();
      await r.close();
    }
  });

  it("groups native plugin tools without changing execution, and scopes group enablement", async () => {
    const manifest = plugin({
      tools: [tool("read_docs"), tool("other_action")],
      connectors: [
        {
          id: "local-docs",
          name: "Local docs",
          description: "Native tool group",
          connection: { type: "native", toolIds: ["read_docs"] },
        },
      ],
    });
    const f = await fixture([manifest]);
    try {
      for (const definition of manifest.tools!)
        f.registry.register(manifest.id, {
          definition,
          execute: async () => "native result",
        });
      const executor = new ToolExecutor(f.registry, async () => true);
      const a = { projectId: "independent", sessionId: "a" };
      await f.config.refresh(a.projectId, a.sessionId);
      await f.config.refresh("independent", "b");
      const rows = await f.connectors.list(a);
      expect(
        rows.filter((row) => row.connectionType === "native"),
      ).toHaveLength(2);
      expect(executor.definitions(context("a"))).toHaveLength(2);
      await f.connectors.disconnect("native:example.connectors:local-docs", a);
      expect(
        executor.definitions(context("a")).map((definition) => definition.id),
      ).toEqual(["other_action"]);
      expect(executor.definitions(context("b"))).toHaveLength(2);
      await f.connectors.setEnabled(
        "native:example.connectors:local-docs",
        null,
        a,
      );
      expect(
        await executor.execute(
          { id: "native", name: "read_docs", input: {} },
          context("a"),
        ),
      ).toContain("native result");
      f.disabled.add("example.connectors:a");
      expect(executor.definitions(context("a"))).toHaveLength(0);
      expect(executor.definitions(context("b"))).toHaveLength(2);
    } finally {
      await f.close();
    }
  });

  it("does not allow managed instances to be overwritten through the legacy MCP editor", async () => {
    const f = await fixture();
    try {
      const id = await f.connectors.create({
        definitionId: "builtin:deepwiki",
        name: "Code docs",
      });
      await expect(
        f.mcp.save({ id, name: "Override", url: "https://other.example/mcp" }),
      ).rejects.toThrow("Managed connectors");
      await expect(
        f.connectors.create({
          definitionId: "builtin:tencent-docs",
          name: "Invalid",
          values: { token: "abc\nInjected: header" },
        }),
      ).rejects.toThrow("凭据格式");
      await expect(
        f.connectors.create({
          definitionId: "builtin:tencent-docs",
          name: "Missing",
        }),
      ).rejects.toThrow("所需的凭据");
      expect(f.store.list()).toHaveLength(1);
    } finally {
      await f.close();
    }
  });
});

it("validates plugin connector ownership, transport permissions, field bindings and host compatibility", () => {
  const native = {
    id: "docs",
    name: "Docs",
    description: "",
    connection: { type: "native" as const, toolIds: ["read_docs"] },
  };
  expect(() => plugin({ connectors: [native] })).toThrow("owning plugin");
  expect(() =>
    plugin({ tools: [tool("read_docs")], connectors: [native, native] }),
  ).toThrow("Duplicate connector");
  expect(() =>
    plugin({
      tools: [tool("read_docs")],
      connectors: [native, { ...native, id: "other" }],
    }),
  ).toThrow("more than one");
  const remote = {
    id: "docs",
    name: "Docs",
    description: "",
    connection: {
      type: "mcp" as const,
      config: { url: "https://example.com/mcp" },
    },
  };
  expect(() => plugin({ permissions: [], connectors: [remote] })).toThrow(
    "permission",
  );
  expect(() =>
    plugin({
      connectors: [
        {
          ...remote,
          fields: [
            {
              id: "token",
              title: "Token",
              target: { type: "env", name: "TOKEN" },
            },
          ],
        },
      ],
    }),
  ).toThrow();
  const withConnector = plugin({ connectors: [remote] });
  expect(hostCompatibilityIssues(withConnector)).toEqual([]);
  expect(
    hostCompatibilityIssues(withConnector, {
      "pal.plugin.api": 1,
      "pal.permission.network.fetch": 1,
    }),
  ).toContain("Unsupported host capability: pal.plugin.connectors@1");
  expect(samePluginApproval(plugin(), withConnector)).toBe(false);
});

it("provides every Octop direct HTTP/SSE/stdio preset with consistent field bindings", async () => {
  expect(builtinConnectors).toHaveLength(13);
  expect(new Set(builtinConnectors.map((row) => row.id)).size).toBe(13);
  const f = await fixture();
  try {
    for (const definition of builtinConnectors) {
      const values = Object.fromEntries(
        (definition.fields ?? []).map((field) => [
          field.id,
          field.target.type === "url"
            ? "https://dify.example/mcp/server/code/mcp"
            : "fixture-value",
        ]),
      );
      await f.connectors.create({
        definitionId: "builtin:" + definition.id,
        name: definition.name,
        values,
      });
    }
    const configs = await f.mcp.list();
    expect(configs).toHaveLength(13);
    expect(configs.find((row) => row.name === "Yuque")?.env).toMatchObject({
      YUQUE_TOKEN: "fixture-value",
      YUQUE_HOST: "fixture-value",
    });
    expect(configs.find((row) => row.name === "DiDi")?.url).toContain(
      "key=fixture-value",
    );
    expect(
      configs.find((row) => row.name === "Tencent Lexiang")?.url,
    ).toContain("company_from=fixture-value");
    expect(
      configs.find((row) => row.name === "Tencent Weiyun")?.headers,
    ).toMatchObject({ WyHeader: "mcp_token=fixture-value" });
    expect(configs.find((row) => row.name === "Youdao Note")?.transport).toBe(
      "sse",
    );
    expect(configs.find((row) => row.name === "Dify")?.url).toBe(
      "https://dify.example/mcp/server/code/mcp",
    );
  } finally {
    await f.close();
  }
});

it("binds dynamic URLs before encoded query fields and preserves headers through real MCP discovery", async () => {
  const remoteServer = await remote();
  const manifest = plugin({
    connectors: [
      {
        id: "dynamic",
        name: "Dynamic",
        description: "",
        connection: {
          type: "mcp",
          config: {
            transport: "http",
            url: "https://example.invalid/mcp?preset=meta",
          },
        },
        fields: [
          {
            id: "key",
            title: "Key",
            secret: true,
            target: { type: "query", name: "key" },
          },
          {
            id: "endpoint",
            title: "URL",
            secret: true,
            target: { type: "url", name: "url" },
          },
          {
            id: "token",
            title: "Token",
            secret: true,
            target: {
              type: "header",
              name: "Authorization",
              prefix: "Bearer ",
            },
          },
        ],
      },
    ],
  });
  const f = await fixture([manifest]);
  try {
    const id = await f.connectors.create({
      definitionId: manifest.id + ":dynamic",
      name: "Dynamic",
      values: {
        key: "key+value&中文",
        endpoint: remoteServer.url + "?preset=meta",
        token: "fixture-private-token",
      },
    });
    const config = (await f.mcp.list()).find((row) => row.id === id)!;
    expect(new URL(config.url!).searchParams.get("key")).toBe("key+value&中文");
    expect(new URL(config.url!).searchParams.get("preset")).toBe("meta");
    await f.connectors.connect(id);
    expect(
      (await f.connectors.list()).find((row) => row.id === id)?.tools,
    ).toEqual(["search"]);
    expect(remoteServer.authorization).toContain(
      "Bearer fixture-private-token",
    );
    expect(JSON.stringify(await f.connectors.list())).not.toContain(
      "fixture-private-token",
    );
    await expect(
      f.connectors.create({
        definitionId: "builtin:dify",
        name: "Invalid",
        values: { mcp_url: "not a URL" },
      }),
    ).rejects.toThrow();
  } finally {
    await f.close();
    await remoteServer.close();
  }
});

it("keeps concurrent same-name accounts distinct and labels legacy duplicates without deleting them", async () => {
  const f = await fixture();
  try {
    await Promise.all(
      [1, 2, 3].map(() =>
        f.connectors.create({ definitionId: "builtin:notion", name: "Notion" }),
      ),
    );
    let rows = await f.connectors.list();
    expect(rows.map((row) => row.name)).toEqual([
      "Notion",
      "Notion (2)",
      "Notion (3)",
    ]);
    await f.connectors.update({ id: rows[1]!.id, name: "Notion" });
    rows = await f.connectors.list();
    const labels = connectorInstanceLabels(rows, true);
    expect(new Set(labels.values()).size).toBe(3);
    expect([...labels.values()]).toContain("Notion · 连接 1");
    expect([...labels.values()]).toContain("Notion · 连接 2");
    expect(f.store.list()).toHaveLength(3);
  } finally {
    await f.close();
  }
});

it("clears an optional account field while retaining an omitted secret in the runtime config", async () => {
  const f = await fixture();
  try {
    const id = await f.connectors.create({
      definitionId: "builtin:yuque",
      name: "Yuque space",
      values: { token: "retained-token", host: "https://space.yuque.com" },
    });
    expect(
      (await f.mcp.list()).find((row) => row.id === id)?.env,
    ).toMatchObject({
      YUQUE_TOKEN: "retained-token",
      YUQUE_HOST: "https://space.yuque.com",
    });
    await f.connectors.update({
      id,
      name: "Yuque space",
      values: { host: null },
    });
    const row = (await f.connectors.list()).find((row) => row.id === id)!;
    expect(row.configuredFields).toEqual(["token"]);
    expect(row.fieldValues).toEqual({});
    const config = (await f.mcp.list()).find((row) => row.id === id)!;
    expect(config.env).toEqual({ YUQUE_TOKEN: "retained-token" });
  } finally {
    await f.close();
  }
});
