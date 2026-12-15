import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it } from "vitest";
import { parsePluginManifest, type PluginSource } from "@yomni/plugin-host";
import {
  hostCompatibilityIssues,
  samePluginApproval,
  type PluginManifest,
} from "@yomni/contracts";
import { __bindPluginModule } from "@yomni/plugin-sdk";
import {
  createDynamicToolProvider,
  createToolProvider,
} from "@yomni/plugin-sdk/tool-provider";
import { connectorsOwnerFixture } from "./fixtures/connectors-owner";
const closes: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close();
});
const tool = (id: string) => ({
  id,
  title: id,
  description: "Local operation",
  inputSchema: { type: "object" },
  requiredPermissions: [],
});
const plugin = (extra: Partial<PluginManifest> = {}) =>
  parsePluginManifest({
    id: "example.connectors",
    apiVersion: 1,
    name: "Service pack",
    version: "1.0.0",
    main: "embedded",
    declarations: {},
    permissions: ["yomni.network.fetch"],
    ...extra,
  });
const withoutTools = ({ tools: _tools, ...rest }: PluginManifest) => rest;
async function fixture(
  manifests: PluginManifest[] = [],
  manager = false,
  dynamic = false,
) {
  const root = await mkdtemp(join(tmpdir(), "yomni-public-connectors-"));
  const sources: PluginSource[] = manifests.map((manifest) => ({
    manifest: manifest.tools?.length
      ? {
          ...(dynamic ? withoutTools(manifest) : manifest),
          provides: {
            [manifest.id + ".tools"]: {
              contract: "yomni.tools.provider",
              apiVersion: 1,
              transport: "reference",
            },
          },
        }
      : manifest,
    load: async () =>
      __bindPluginModule({
        activate: async (host) =>
          manifest.tools?.length
            ? {
                services: {
                  [host.pluginId + ".tools"]: dynamic
                    ? createDynamicToolProvider(host, {
                        snapshot: () => ({
                          revision: "fixture",
                          tools: manifest.tools!.map((definition) => ({
                            definition,
                            execute: async () => "native result",
                          })),
                        }),
                      })
                    : createToolProvider(
                        host,
                        manifest.tools.map((definition) => ({
                          definition,
                          execute: async () => "native result",
                        })),
                      ),
                },
              }
            : {},
      }),
  }));
  const value = await connectorsOwnerFixture(root, { sources, manager });
  closes.push(async () => {
    await value.close();
    await rm(root, { recursive: true, force: true });
  });
  return { ...value, root, connectors: value.client };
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

it("keeps account instances encrypted and redacted while retaining omitted credentials across restart", async () => {
  const f = await fixture();
  const a = await f.client.create({
    definitionId: "builtin:tencent-docs",
    name: "Work",
    values: { token: "private-alpha" },
  });
  const b = await f.client.create({
    definitionId: "builtin:tencent-docs",
    name: "Personal",
    values: { token: "private-beta" },
  });
  expect(a).not.toBe(b);
  expect(JSON.stringify(await f.client.list())).not.toContain("private-");
  expect(
    await readFile(join(f.root, "yomni.connectors/connectors.json"), "utf8"),
  ).not.toContain("private-");
  await f.client.update({ id: a, name: "Renamed" });
  await f.restart();
  expect((await f.client.readConfiguration(a)).headers).toEqual(
    expect.objectContaining({
      Authorization: expect.stringContaining("private-alpha"),
    }),
  );
  await f.client.remove(a);
  expect((await f.client.list()).map((row) => row.id)).toEqual([b]);
});
it("provides the built-in presets and binds each configured transport field", async () => {
  const f = await fixture();
  const definitions = (await f.client.catalog()).filter(
    (row) => row.source.kind === "builtin",
  );
  expect(definitions.map((row) => row.id).sort()).toEqual([
    "builtin:deepwiki",
    "builtin:dida365",
    "builtin:didi",
    "builtin:dify",
    "builtin:figma",
    "builtin:github",
    "builtin:notion",
    "builtin:openalex",
    "builtin:tencent-ardot",
    "builtin:tencent-docs",
    "builtin:tencent-lexiang",
    "builtin:tencent-meeting",
    "builtin:tencent-weiyun",
    "builtin:youdao-note",
    "builtin:yuque",
  ]);
  for (const definition of definitions)
    await f.client.create({
      definitionId: definition.id,
      name: definition.name,
      values: Object.fromEntries(
        (definition.fields ?? []).map((field) => [
          field.id,
          field.target.type === "url"
            ? "https://dify.example/mcp/server/code/mcp"
            : "fixture-value",
        ]),
      ),
    });
  const configs = await Promise.all(
    (await f.client.list()).map((row) => f.client.readConfiguration(row.id)),
  );
  expect(configs.find((row) => row.name === "Yuque")?.env).toMatchObject({
    YUQUE_TOKEN: "fixture-value",
    YUQUE_HOST: "fixture-value",
  });
  expect(configs.find((row) => row.name === "DiDi")?.url).toContain(
    "key=fixture-value",
  );
  expect(
    configs.find((row) => row.name === "Tencent Weiyun")?.headers,
  ).toMatchObject({ WyHeader: "mcp_token=fixture-value" });
  expect(configs.find((row) => row.name === "Youdao Note")?.transport).toBe(
    "sse",
  );
  expect(configs.find((row) => row.name === "Dify")?.url).toBe(
    "https://dify.example/mcp/server/code/mcp",
  );
});
it("names concurrent accounts independently and clears optional fields without deleting an omitted secret", async () => {
  const f = await fixture();
  await Promise.all(
    [1, 2, 3].map(() =>
      f.client.create({ definitionId: "builtin:notion", name: "Notion" }),
    ),
  );
  const rows = await f.client.list();
  expect(rows.map((row) => row.name)).toEqual([
    "Notion",
    "Notion (2)",
    "Notion (3)",
  ]);
  await f.client.update({ id: rows[1]!.id, name: "Notion" });
  expect(await f.client.list()).toHaveLength(3);
  const id = await f.client.create({
    definitionId: "builtin:yuque",
    name: "Space",
    values: { token: "retained-token", host: "https://space.yuque.com" },
  });
  await f.client.update({ id, name: "Space", values: { host: null } });
  expect((await f.client.readConfiguration(id)).env).toEqual({
    YUQUE_TOKEN: "retained-token",
  });
  expect((await f.client.list()).find((row) => row.id === id)).toMatchObject({
    configuredFields: ["token"],
    fieldValues: {},
  });
});
it("rejects overwriting managed instances and invalid credentials before persisting", async () => {
  const f = await fixture();
  const id = await f.client.create({
    definitionId: "builtin:deepwiki",
    name: "Docs",
  });
  await expect(
    f.client.save({ id, name: "Override", url: "https://other.example/mcp" }),
  ).rejects.toThrow(/managed/i);
  for (const token of ["abc\nInjected:header", ""])
    await expect(
      f.client.create({
        definitionId: "builtin:tencent-docs",
        name: "Invalid",
        values: { token },
      }),
    ).rejects.toThrow();
  expect(await f.client.list()).toHaveLength(1);
});
it("uses declared provider fields for live MCP requests and revokes scoped credentials on source disable", async () => {
  const r = await remote();
  closes.push(r.close);
  const f = await fixture([r.manifest]);
  const scope = { projectId: "p", sessionId: "a" };
  const id = await f.client.create({
    definitionId: "example.connectors:docs",
    name: "Docs",
    values: { token: "execution-secret" },
  });
  await f.client.connect(id, scope);
  expect(r.authorization).toContain("Bearer execution-secret");
  const lease = await f.client.snapshot(scope);
  expect(lease.configurations[0]?.headers?.Authorization).toBe(
    "Bearer execution-secret",
  );
  f.enabled.delete(r.manifest.id);
  await f.runtime.reconcile(f.enabled);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(lease.signal.aborted).toBe(true);
  expect((await f.client.list(scope)).find((row) => row.id === id)?.state).toBe(
    "unavailable",
  );
});
it.each([false, true])(
  "uses the canonical tools owner for static/dynamic native group switches (%s) without changing loading preferences",
  async (dynamic) => {
    const manifest = plugin({
      tools: [tool("read_docs"), tool("other_action")],
      connectors: [
        {
          id: "local-docs",
          name: "Local docs",
          description: "Native group",
          connection: { type: "native", toolIds: ["read_docs"] },
        },
      ],
    });
    const effective: PluginManifest = dynamic
      ? {
          ...manifest,
          connectors: [
            ...manifest.connectors!,
            {
              id: "other-tools",
              name: "Other tools",
              description: "",
              connection: { type: "native", toolIds: ["other_action"] },
            },
          ],
        }
      : manifest;
    const f = await fixture([effective], true, dynamic);
    const a = { projectId: "p", sessionId: "a" },
      b = { projectId: "p", sessionId: "b" };
    expect(
      (await f.client.list(a)).filter((row) => row.connectionType === "native"),
    ).toHaveLength(2);
    await f.client.disconnect("native:example.connectors:local-docs", a);
    expect(
      (await f.client.list(a)).find((row) => row.id.endsWith(":local-docs"))
        ?.enabled,
    ).toBe(false);
    expect(
      (await f.client.list(b)).find((row) => row.id.endsWith(":local-docs"))
        ?.enabled,
    ).toBe(true);
    const preferences = JSON.parse(
      await readFile(join(f.root, "yomni.agent-tools/tools.json"), "utf8"),
    );
    expect(JSON.stringify(preferences)).not.toContain('"off"');
    await f.client.setEnabled("native:example.connectors:local-docs", null, a);
    expect(
      (await f.client.list(a)).find((row) => row.id.endsWith(":local-docs"))
        ?.enabled,
    ).toBe(true);
  },
);
it("validates connector metadata and compatibility through the standard declaration parser", () => {
  const native = {
    id: "docs",
    name: "Docs",
    description: "",
    connection: { type: "native" as const, toolIds: ["read_docs"] },
  };
  expect(() =>
    plugin({ tools: [tool("read_docs")], connectors: [native, native] }),
  ).toThrow("Duplicate connector");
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
  const declared = plugin({ connectors: [remote] });
  expect(hostCompatibilityIssues(declared)).toEqual([]);
  expect(
    hostCompatibilityIssues(declared, {
      "yomni.plugin.api": 1,
      "yomni.permission.network.fetch": 1,
    }),
  ).toContain("Unsupported host capability: yomni.plugin.connectors@1");
  expect(samePluginApproval(plugin(), declared)).toBe(false);
});
