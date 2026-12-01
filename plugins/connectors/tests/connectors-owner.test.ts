import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer, type ServerResponse } from "node:http";
import { once } from "node:events";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import { createRequire } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import {
  SKILL_SOURCE_CONTRACT,
  type SkillSourceCatalog,
} from "@yomni/contracts/skills";
import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import { __bindPluginModule } from "@yomni/plugin-sdk";
import {
  ConnectorsClient,
  CONNECTOR_CATALOG_CONTRACT,
  CONNECTOR_OPERATIONS_CONTRACT,
  CONNECTOR_OAUTH_CONTRACT,
  MCP_CONFIGURATIONS_CONTRACT,
  CONNECTOR_CONFIGURATION_READ_CONTRACT,
} from "@yomni/plugin-sdk/connectors";
import {
  TOOL_PROVIDER_CONTRACT,
  type ToolProviderCatalog,
} from "@yomni/contracts/tool-provider";
import type { PluginContext, ServiceHandle } from "@yomni/contracts/plugin";
import type { ToolContext } from "@yomni/contracts";
import { browserPortAllowed } from "../src/browser-port";
import { activate } from "../src/index";
import pkg from "../package.json";
import manifest from "../yomni-manifest.json";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
async function fixture(
  options: { privateConfigs?: boolean; spawn?: boolean; root?: string } = {},
) {
  const root =
    options.root ?? (await mkdtemp(join(tmpdir(), "yomni-connectors-owner-")));
  const enabled = new Set([
    "yomni.connectors",
    "yomni.agent-tools",
    "example.consumer",
    "example.platform",
  ]);
  const runtime = new PluginRuntime(
    [],
    (id) => enabled.has(id),
    async (id) => join(root, id),
  );
  cleanup.push(async () => {
    await runtime.close();
    if (!options.root) await rm(root, { recursive: true, force: true });
  });
  runtime.add({
    manifest: parsePluginManifest({
      id: pkg.yomni.id,
      name: pkg.name,
      version: pkg.version,
      apiVersion: 1,
      main: "embedded",
      ...manifest,
    }),
    load: async () => __bindPluginModule({ activate }),
  });
  const managerRoot = new URL("../../agent-tools/", import.meta.url);
  const managerPkg = JSON.parse(
    await readFile(new URL("package.json", managerRoot), "utf8"),
  );
  const managerDeclaration = JSON.parse(
    await readFile(new URL("yomni-manifest.json", managerRoot), "utf8"),
  );
  runtime.add({
    manifest: parsePluginManifest({
      id: managerPkg.yomni.id,
      name: managerPkg.name,
      version: managerPkg.version,
      apiVersion: 1,
      main: managerPkg.exports,
      ...managerDeclaration,
    }),
    load: async () => {
      const require = createRequire(import.meta.url),
        entry = fileURLToPath(new URL(managerPkg.exports, managerRoot));
      delete require.cache[require.resolve(entry)];
      return require(entry);
    },
  });
  const browser = vi.fn(async (_url: string) => {});
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.platform",
      name: "Generic platform fixture",
      version: "1",
      apiVersion: 1,
      main: "embedded",
      declarations: {},
      permissions: [
        "yomni.storage.read",
        "yomni.storage.write",
        "yomni.process.spawn",
      ],
      provides: {
        "example.platform.secrets": {
          contract: "yomni.platform.secure-storage",
          apiVersion: 1,
        },
        "example.platform.shell": {
          contract: "yomni.platform.shell",
          apiVersion: 1,
        },
      },
    }),
    load: async () =>
      __bindPluginModule({
        activate: async () => ({
          services: {
            "example.platform.secrets": {
              contract: "yomni.platform.secure-storage",
              apiVersion: 1,
              methods: {
                status: {
                  requiredPermissions: ["yomni.storage.read"],
                  call: async () => ({ available: true }),
                },
                encrypt: {
                  requiredPermissions: ["yomni.storage.write"],
                  call: async (input) => ({
                    ciphertext:
                      "sealed:" +
                      Buffer.from((input as { value: string }).value).toString(
                        "base64",
                      ),
                  }),
                },
                decrypt: {
                  requiredPermissions: ["yomni.storage.read"],
                  call: async (input) => ({
                    value: Buffer.from(
                      (input as { ciphertext: string }).ciphertext.slice(7),
                      "base64",
                    ).toString(),
                  }),
                },
              },
            },
            "example.platform.shell": {
              contract: "yomni.platform.shell",
              apiVersion: 1,
              methods: {
                openExternal: {
                  requiredPermissions: ["yomni.process.spawn"],
                  call: async (input) =>
                    browser((input as { url: string }).url),
                },
              },
            },
          },
        }),
      }),
  });
  let context!: PluginContext;
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.consumer",
      name: "Ordinary connectors consumer",
      version: "1",
      apiVersion: 1,
      main: "embedded",
      declarations: {},
      permissions: [
        "yomni.connectors.read",
        "yomni.storage.read",
        "yomni.agent-tools.read",
        "yomni.agent-tools.execute",
        "yomni.agent-tools.manage",
        "yomni.connectors.write",
        ...(options.spawn === false ? [] : ["yomni.process.spawn"]),
        "yomni.network.fetch",
        ...(options.privateConfigs === false
          ? []
          : ["yomni.connectors.configurations.read"]),
      ],
      consumes: {
        toolCatalog: {
          contract: "yomni.agent-tools.catalog",
          apiVersion: 1,
          autoBind: true,
        },
        toolExecution: {
          contract: "yomni.agent-tools.execution",
          apiVersion: 1,
          transport: "reference",
          autoBind: true,
        },
        toolManagement: {
          contract: "yomni.agent-tools.management",
          apiVersion: 1,
          autoBind: true,
        },
        catalog: { ...CONNECTOR_CATALOG_CONTRACT, autoBind: true },
        operations: { ...CONNECTOR_OPERATIONS_CONTRACT, autoBind: true },
        oauth: { ...CONNECTOR_OAUTH_CONTRACT, autoBind: true },
        configurationRead: {
          ...CONNECTOR_CONFIGURATION_READ_CONTRACT,
          autoBind: true,
          optional: true,
          bindingMode: "dynamic",
        },
        configurations: {
          ...MCP_CONFIGURATIONS_CONTRACT,
          autoBind: true,
          optional: true,
          bindingMode: "dynamic",
        },
        tools: { ...TOOL_PROVIDER_CONTRACT, autoBind: true },
        skillSource: { ...SKILL_SOURCE_CONTRACT, autoBind: true },
      },
    }),
    load: async () =>
      __bindPluginModule({
        activate: async (host) => {
          context = host;
          return {};
        },
      }),
  });
  await runtime.reconcile(enabled, {});
  const states = runtime.list();
  expect(states.filter((state) => state.state === "error")).toEqual([]);
  const client = new ConnectorsClient({
    catalog: context.services!.catalog,
    operations: context.services!.operations,
    oauth: context.services!.oauth,
    ...(context.services!.configurations
      ? { configurations: context.services!.configurations }
      : {}),
    ...(context.services!.configurationRead
      ? { configurationRead: context.services!.configurationRead }
      : {}),
  });
  const tools = context.services!.tools!;
  const manager = new AgentToolsClient({
    catalog: context.services!.toolCatalog!,
    execution: context.services!.toolExecution!,
    management: context.services!.toolManagement!,
  });
  await manager.setApprovalMode("ask");
  const log = join(root, "mcp.log");
  const create = async () =>
    client.save({
      name: "Local fixture",
      transport: "stdio",
      command: process.execPath,
      args: [
        fileURLToPath(new URL("./fixtures/mcp-server.cjs", import.meta.url)),
      ],
      env: {
        MCP_LOG: log,
        MCP_FIXTURE_CONTROL: join(root, "mcp-control"),
        TEST_SECRET: "sensitive-key",
      },
    });
  return {
    root,
    runtime,
    enabled,
    context,
    client,
    tools,
    skillSource: context.services!.skillSource!,
    create,
    log,
    browser,
    manager,
  };
}
it("discovers verified skills from a scoped tools-free MCP server and rejects a changed manifest", async () => {
  const f = await fixture();
  const uri = "skill://guide/SKILL.md";
  const resourceUri = "skill://guide/references/note.txt";
  const doc =
    "---\nname: guide\ndescription: Project guide\n---\nVerified instructions";
  const requests: string[] = [];
  let attachment = "first";
  let corrupt = false;
  const file = (uri: string, value: string) => ({
    uri,
    size: Buffer.byteLength(value),
    digest: "sha256:" + createHash("sha256").update(value).digest("hex"),
  });
  const server = createServer(async (req, res) => {
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    if (request.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    requests.push(request.method);
    const skill = {
      uri,
      frontmatter: { name: "guide", description: "Project guide" },
      resources: [file(uri, doc), file(resourceUri, attachment)],
    };
    const result =
      request.method === "initialize"
        ? {
            protocolVersion: "2025-11-25",
            capabilities: {
              resources: {},
              extensions: { "io.modelcontextprotocol/skills": {} },
            },
            serverInfo: { name: "skill-server", version: "1" },
          }
        : request.method === "skills/list"
          ? { skills: [] }
          : request.method === "skills/get"
            ? { skill }
            : {
                contents: [
                  {
                    uri: request.params.uri,
                    text: corrupt
                      ? "changed in transit"
                      : request.params.uri === uri
                        ? doc
                        : attachment,
                  },
                ],
              };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const { port } = server.address() as { port: number };
  const id = await f.client.save({
    name: "Skills fixture",
    url: `http://127.0.0.1:${port}/mcp`,
  });
  const scope = { projectId: "project-a", sessionId: "session-a" };
  await f.client.connect(id, scope);
  expect(requests).not.toContain("tools/list");
  expect(await f.skillSource.call("catalog", {}, scope)).toMatchObject({
    skills: [],
    supportsLookup: true,
  });
  const lookup = (scope: { projectId: string; sessionId: string }) =>
    f.skillSource.call("lookup", { sourceId: id, uri }, scope) as Promise<{
      revision: string;
      metadata: SkillSourceCatalog["skills"][number];
    } | null>;
  expect(
    await lookup({ projectId: "outside", sessionId: "outside" }),
  ).toBeNull();
  const entry = (await lookup(scope))!;
  const request = {
    id: entry.metadata.id,
    revision: entry.revision,
    contentVersion: entry.metadata.contentVersion,
  };
  expect(requests).not.toContain("resources/read");
  expect(await f.skillSource.call("read", request, scope)).toBe(
    "Verified instructions",
  );
  expect(
    await f.skillSource.call(
      "resource",
      { ...request, path: "references/note.txt", offset: 0 },
      scope,
    ),
  ).toMatchObject({ content: "first", nextOffset: null });
  corrupt = true;
  await expect(f.skillSource.call("read", request, scope)).rejects.toThrow(
    "digest verification",
  );
  corrupt = false;
  attachment = "second";
  expect(await f.skillSource.call("validate", request, scope)).toBe(false);
  expect((await lookup(scope))?.metadata.contentVersion).not.toBe(
    request.contentVersion,
  );
  await f.client.disconnect(id, scope);
  expect(await lookup(scope)).toBeNull();
}, 12_000);
async function stdioEvents(log: string) {
  return (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { type: string; method?: string; pid?: number });
}

it("keeps a scoped stdio catalog across restart and shares the first startup", async () => {
  const first = await fixture();
  const id = await first.create();
  await first.client.connect(id, { projectId: "project-a" });
  await first.runtime.close();
  const restarted = await fixture({ root: first.root });
  expect(
    (await restarted.client.list({ projectId: "project-a" }))[0],
  ).toMatchObject({
    onDemand: true,
    tools: ["echo"],
  });
  expect(
    (await catalog(restarted.tools, request("other"))).definitions,
  ).toHaveLength(0);
  expect(
    (await stdioEvents(first.log)).filter((event) => event.type === "started"),
  ).toHaveLength(1);
  const [one, two] = await Promise.all([
    pendingTool(restarted.manager, request(), { value: "one" }),
    pendingTool(restarted.manager, request(), { value: "two" }),
  ]);
  await Promise.all([one.approve(), two.approve()]);
  const [firstResult, secondResult] = await Promise.all([
    one.result,
    two.result,
  ]);
  expect(JSON.stringify(firstResult)).toContain("one");
  expect(JSON.stringify(secondResult)).toContain("two");
  expect(
    (await stdioEvents(first.log)).filter((event) => event.type === "started"),
  ).toHaveLength(2);
  expect(
    (await stdioEvents(first.log)).filter(
      (event) => event.method === "tools/call",
    ),
  ).toHaveLength(2);
}, 12_000);

it("rejects stale cached tools after discovery and preserves scope during an explicit test", async () => {
  const first = await fixture();
  const id = await first.create();
  const scope = { projectId: "project-a" };
  await first.client.connect(id, scope);
  await first.runtime.close();
  await writeFile(join(first.root, "mcp-control"), "changed");
  const restarted = await fixture({ root: first.root });
  const stale = await pendingTool(restarted.manager);
  await stale.approve();
  const failure = await stale.result.catch((error: unknown) => String(error));
  expect(JSON.stringify(failure)).toMatch(
    /tool changed|tool no longer|no longer available/i,
  );
  expect(
    (await stdioEvents(first.log)).some(
      (event) => event.method === "tools/call",
    ),
  ).toBe(false);
  await restarted.client.testConnection(id, scope);
  expect((await restarted.client.list())[0]).toMatchObject({ enabled: false });
  expect((await restarted.client.list(scope))[0]).toMatchObject({
    enabled: true,
    state: "connected",
  });
}, 12_000);
it("closes a lazy stdio startup when its last approved caller cancels", async () => {
  const first = await fixture();
  const id = await first.create();
  await first.client.connect(id, { projectId: "project-a" });
  await first.runtime.close();
  await writeFile(join(first.root, "mcp-control"), "slow");
  const restarted = await fixture({ root: first.root });
  const pending = await pendingTool(restarted.manager);
  await pending.approve();
  let pid: number | undefined;
  await waitFor(async () => {
    pid = (await stdioEvents(first.log)).filter((event) => event.type === "started")[1]?.pid;
    return pid !== undefined;
  });
  pending.lifetime.abort();
  await pending.result.catch(() => {});
  await waitFor(() => !running(pid!));
  expect((await stdioEvents(first.log)).filter((event) => event.method === "tools/call")).toHaveLength(0);
}, 12_000);
function request(
  projectId = "project-a",
  sessionId = "session-a",
): Omit<ToolContext, "signal" | "reportProgress"> {
  return { projectId, sessionId, runId: "run-a" } as Omit<
    ToolContext,
    "signal" | "reportProgress"
  >;
}
async function catalog(handle: ServiceHandle, context = request()) {
  return handle.call(
    "catalog",
    { context },
    {
      ...(context.projectId ? { projectId: context.projectId } : {}),
      sessionId: context.sessionId,
    },
  ) as Promise<ToolProviderCatalog>;
}
async function pendingTool(
  manager: AgentToolsClient,
  context = request(),
  input: unknown = { value: "hello" },
) {
  const lifetime = new AbortController(),
    ctx = { ...context, signal: lifetime.signal };
  const executor = await manager.openExecutor(ctx);
  cleanup.push(() => executor.close());
  const tool = executor
      .catalog()
      .find((tool) => tool.id.startsWith("mcp_"))!.id,
    call = { id: randomUUID(), name: tool, input };
  const result = executor.execute(call, ctx);
  void result.catch(() => {});
  let approvalId = "";
  await vi.waitFor(async () => {
    approvalId =
      (await manager.approvals()).pending.find(
        (item) => item.call.id === call.id,
      )?.id ?? "";
    expect(approvalId).not.toBe("");
  });
  return {
    result,
    approve: () => manager.resolveApproval(approvalId, true),
    executor,
    lifetime,
  };
}
async function waitFor(check: () => Promise<boolean> | boolean) {
  await vi.waitFor(async () => expect(await check()).toBe(true), {
    timeout: 5000,
  });
}
function running(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
async function httpFixture({ sessionful = false, legacySse = false } = {}) {
  let base = "";
  let accessToken = "private-oauth-token";
  let pingStatus: number | "unsupported" | undefined;
  let toolStatus: number | undefined;
  let allowRefresh = true;
  let events: ServerResponse | undefined;
  let sessionId: string | undefined;
  let sessionCount = 0;
  const authorizations: string[] = [];
  const grants: URLSearchParams[] = [];
  const requests: { method: string; sessionId?: string }[] = [];
  const server = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url?.startsWith("/.well-known/oauth-authorization-server"))
      return res.end(
        JSON.stringify({
          issuer: base,
          authorization_endpoint: base + "/authorize",
          token_endpoint: base + "/token",
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
        }),
      );
    if (req.url === "/token") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const grant = new URLSearchParams(body);
      grants.push(grant);
      if (grant.get("grant_type") === "refresh_token") {
        if (!allowRefresh)
          return res
            .writeHead(400)
            .end(JSON.stringify({ error: "invalid_grant" }));
        accessToken = "private-oauth-refreshed";
        pingStatus = undefined;
      }
      return res.end(
        JSON.stringify({
          access_token: accessToken,
          refresh_token: "private-refresh-token",
          token_type: "Bearer",
          expires_in: 3600,
        }),
      );
    }
    if (new URL(req.url ?? "/", "http://127.0.0.1").pathname !== "/mcp")
      return res.writeHead(404).end("{}");
    if (legacySse && req.method === "GET") {
      events = res;
      res.writeHead(200, { "content-type": "text/event-stream" });
      return res.write("event: endpoint\ndata: /mcp\n\n");
    }
    if (req.method !== "POST") return res.writeHead(405).end();
    authorizations.push(String(req.headers.authorization ?? ""));
    let body = "";
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    if (input.id === undefined) return res.writeHead(202).end();
    const received = req.headers["mcp-session-id"] as string | undefined;
    requests.push({
      method: input.method,
      ...(received ? { sessionId: received } : {}),
    });
    if (sessionful) {
      if (input.method === "initialize") {
        sessionId = `session-${++sessionCount}`;
        res.setHeader("mcp-session-id", sessionId);
      } else if (!sessionId || received !== sessionId) {
        return res.writeHead(404).end("{}");
      }
    }
    const respond = (
      body: { result: unknown } | { error: { code: number; message: string } },
    ) => {
      const message = JSON.stringify({ jsonrpc: "2.0", id: input.id, ...body });
      if (!legacySse) return res.end(message);
      events?.write(`event: message\ndata: ${message}\n\n`);
      return res.writeHead(202).end();
    };
    const failure =
      input.method === "ping"
        ? pingStatus
        : input.method === "tools/call"
          ? toolStatus
          : undefined;
    if (failure === "unsupported")
      return respond({ error: { code: -32601, message: "Method not found" } });
    if (failure) {
      if (failure === 401)
        res.setHeader("www-authenticate", 'Bearer error="invalid_token"');
      if (failure === 403 && input.method === "tools/call")
        res.setHeader(
          "www-authenticate",
          'Bearer error="insufficient_scope", scope="write"',
        );
      return res.writeHead(failure).end("{}");
    }
    const result =
      input.method === "initialize"
        ? {
            protocolVersion: legacySse ? "2024-11-05" : "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "http fixture", version: "1" },
          }
        : input.method === "tools/list"
          ? { tools: [{ name: "read", inputSchema: { type: "object" } }] }
          : input.method === "ping"
            ? {}
            : { content: [{ type: "text", text: "HTTP result" }] };
    return respond({ result });
  });
  for (;;) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as { port: number };
    if (browserPortAllowed(port)) {
      base = `http://127.0.0.1:${port}`;
      break;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return {
    base,
    grants,
    authorizations,
    requests,
    failPing: (status: number, refresh = true) => {
      pingStatus = status;
      allowRefresh = refresh;
    },
    skipPing: () => {
      pingStatus = "unsupported";
    },
    failTool: (status: number) => {
      toolStatus = status;
    },
    expire: () => {
      sessionId = undefined;
    },
  };
}
async function signedInToolFixture(transport: "http" | "sse" = "http") {
  const f = await fixture();
  const http = await httpFixture({ legacySse: transport === "sse" });
  f.browser.mockImplementation(async (url: string) => {
    const params = new URL(url).searchParams;
    await fetch(
      `${params.get("redirect_uri")}?state=${params.get("state")}&code=test`,
    );
  });
  const id = await f.client.save({
    name: "OAuth fixture",
    transport,
    url: http.base + "/mcp",
    oauth: { clientId: "public-client" },
  });
  await f.client.login(id, { projectId: "project-a" });
  return { ...f, id, http };
}
describe("connectors owner through ordinary declared services", () => {
  it("owns scoped installation plans without returning secrets and deduplicates confirmed imports", async () => {
    const f = await fixture();
    const http = await httpFixture();
    const scope = { projectId: "project-a", sessionId: "session-a" };
    const source = JSON.stringify({
      mcpServers: {
        Docs: {
          transport: "http",
          url: http.base + "/mcp?private=key",
          headers: { Authorization: "private-plan-secret" },
        },
      },
    });
    const first = await f.client.resolveSource(source, scope);
    expect(JSON.stringify(first)).not.toContain("private-plan-secret");
    expect(JSON.stringify(first)).not.toContain("private=key");
    await expect(
      f.client.previewPlan(first.plans[0]!.id, {
        ...scope,
        sessionId: "different",
      }),
    ).rejects.toThrow("another conversation");
    const result = await f.client.installPlan(
      first.plans[0]!.id,
      "project",
      scope,
    );
    expect(result.status).toBe("installed");
    expect((await f.client.list({ projectId: "project-a" }))[0]?.enabled).toBe(
      true,
    );
    expect((await f.client.list({ projectId: "project-b" }))[0]?.enabled).toBe(
      false,
    );
    const second = await f.client.resolveSource(source, scope);
    expect(
      (await f.client.installPlan(second.plans[0]!.id, "project", scope))
        .status,
    ).toBe("already_installed");
    expect(await f.client.list()).toHaveLength(1);
  });
  it("rolls back a failed new installation and revokes plans with the actual caller activation", async () => {
    const f = await fixture();
    const scope = { projectId: "project-a", sessionId: "session-a" };
    const resolved = await f.client.resolveSource(
      "https://127.0.0.1:1/mcp",
      scope,
    );
    await expect(
      f.client.installPlan(resolved.plans[0]!.id, "global", scope),
    ).rejects.toThrow();
    expect(await f.client.list()).toEqual([]);
    const next = await f.client.resolveSource(
      "https://example.test/mcp",
      scope,
    );
    f.enabled.delete("example.consumer");
    await f.runtime.reconcile(f.enabled, {});
    f.enabled.add("example.consumer");
    await f.runtime.reconcile(f.enabled, {});
    const fresh = new ConnectorsClient({
      catalog: f.runtime.serviceHandle("example.consumer", "catalog"),
    });
    await expect(fresh.previewPlan(next.plans[0]!.id, scope)).rejects.toThrow(
      "expired",
    );
  });
  it("replaces a full configuration without retaining removed credentials or an old transport", async () => {
    const f = await fixture();
    const id = await f.client.save({
      name: "Old HTTP",
      transport: "http",
      url: "https://example.test/mcp",
      headers: { Authorization: "remove-this" },
    });
    await f.client.save({
      id,
      name: "New local",
      transport: "stdio",
      command: process.execPath,
      args: ["--version"],
    });
    const config = await f.client.readConfiguration(id);
    expect(config).toMatchObject({ transport: "stdio", args: ["--version"] });
    expect(config).not.toHaveProperty("url");
    expect(config).not.toHaveProperty("headers");
  });
  it("does not start stdio without actual process authority while HTTP remains available", async () => {
    const f = await fixture({ spawn: false });
    const id = await f.create();
    await expect(f.client.connect(id)).rejects.toMatchObject({
      code: "PERMISSION",
    });
    await expect(readFile(f.log)).rejects.toMatchObject({ code: "ENOENT" });
    const http = await httpFixture();
    const remote = await f.client.save({
      name: "HTTP without process permission",
      transport: "http",
      url: http.base + "/mcp",
    });
    await f.client.connect(remote);
    expect(
      (await f.client.list()).find((row) => row.id === remote)?.state,
    ).toBe("connected");
  });
  it("does not start stdio through read-only or reduced-budget authority", async () => {
    const f = await fixture();
    const id = await f.create();
    for (const policy of [
      { readOnly: true },
      {
        permissionBudget: [
          "yomni.connectors.read",
          "yomni.connectors.write",
          "yomni.network.fetch",
          "yomni.storage.read",
          "yomni.storage.write",
        ],
      },
    ])
      await expect(
        f.context.withCallPolicy!(policy, () => f.client.connect(id)),
      ).rejects.toThrow();
    await expect(readFile(f.log)).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("reopens only a previously authorized identical configuration and requires confirmation after it changes", async () => {
    const f = await fixture();
    const id = await f.create();
    await f.client.connect(id);
    await f.runtime.close();
    const restarted = await fixture({ root: f.root });
    expect((await restarted.client.list())[0]).toMatchObject({
      onDemand: true,
    });
    expect(
      (await stdioEvents(f.log)).filter((event) => event.type === "started"),
    ).toHaveLength(1);
    await restarted.client.testConnection(id);
    await restarted.runtime.close();
    const path = join(f.root, "yomni.connectors", "connectors.json"),
      state = JSON.parse(await readFile(path, "utf8"));
    const row = state.records.find((row: { id: string }) => row.id === id);
    const payload = JSON.parse(
      Buffer.from(row.sealed.slice(7), "base64").toString(),
    );
    payload.config.args.push("changed-after-approval");
    row.sealed =
      "sealed:" + Buffer.from(JSON.stringify(payload)).toString("base64");
    await writeFile(path, JSON.stringify(state));
    const changed = await fixture({ root: f.root });
    expect(
      (await readFile(f.log, "utf8"))
        .split("\n")
        .filter((line) => line.includes('"started"')),
    ).toHaveLength(2);
    expect(
      changed.runtime
        .list()
        .find((row) => row.manifest.id === "yomni.connectors")?.state,
    ).toBe("active");
    expect((await changed.client.list())[0]?.onDemand).toBeUndefined();
  });
  it("validates an entire import before persisting or opening any server", async () => {
    const f = await fixture();
    await expect(
      f.client.importConfigs([
        { name: "Valid", url: "https://example.test/mcp" },
        { name: "Invalid", transport: "stdio" },
      ]),
    ).rejects.toThrow();
    expect(await f.client.list()).toEqual([]);
    const ids = await f.client.importConfigs(
      await f.client.parseSource(
        JSON.stringify({
          mcpServers: {
            fixture: {
              command: process.execPath,
              args: ["--version"],
              disabled: true,
            },
          },
        }),
      ),
    );
    expect(ids).toHaveLength(1);
    expect((await f.client.list())[0]?.enabled).toBe(false);
    await expect(readFile(f.log)).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("owns encrypted configurations, redacts ordinary projections and revokes a configuration lease", async () => {
    const f = await fixture();
    const id = await f.create();
    await f.client.connect(id, { projectId: "project-a" });
    const list = await f.client.list({ projectId: "project-a" });
    expect(JSON.stringify(list)).not.toContain("sensitive-key");
    const projection = await f.client.configuration(id);
    expect(projection).not.toHaveProperty("env");
    expect(projection.configuredEnvironment).toContain("TEST_SECRET");
    expect(
      (await f.client.servers({ projectId: "project-a" }))[0],
    ).not.toHaveProperty("args");
    expect((await f.client.readConfiguration(id)).env?.TEST_SECRET).toBe(
      "sensitive-key",
    );
    expect(
      await readFile(
        join(f.root, "yomni.connectors", "connectors.json"),
        "utf8",
      ),
    ).not.toContain("sensitive-key");
    const lifetime = new AbortController();
    const snapshot = await f.client.snapshot(
      { projectId: "project-a" },
      lifetime.signal,
    );
    expect(snapshot.configurations[0]?.env?.TEST_SECRET).toBe("sensitive-key");
    expect(snapshot.signal.aborted).toBe(false);
    lifetime.abort();
    expect(snapshot.signal.aborted).toBe(true);
  });
  it("requires the dedicated private configuration permission for ordinary selection", async () => {
    const f = await fixture({ privateConfigs: false });
    expect(f.context.services?.configurations).toBeUndefined();
    await expect(
      f.context.selectService!("configurations", {
        provider: "yomni.connectors",
        service: "yomni.connectors.configurations",
      }),
    ).rejects.toMatchObject({ code: "PERMISSION" });
  });
  it("publishes connected tools through the real tools owner and never revives an old preparation", async () => {
    const f = await fixture(),
      id = await f.create();
    expect((await catalog(f.tools)).definitions).toEqual([]);
    await f.client.connect(id, { projectId: "project-a" });
    const current = await pendingTool(f.manager);
    await current.approve();
    expect(await current.result).toContain("hello");
    const old = await pendingTool(f.manager);
    const before = (await readFile(f.log, "utf8")).split('"tools/call"').length;
    await f.client.disconnect(id, { projectId: "project-a" });
    await f.client.connect(id, { projectId: "project-a" });
    await old.approve().catch(() => {});
    expect(await old.result).toMatch(
      /cancel|aborted|unavailable|catalog|changed/i,
    );
    expect((await readFile(f.log, "utf8")).split('"tools/call"')).toHaveLength(
      before,
    );
  });
  it("reconnects an expired HTTP session without replaying the failed tool call", async () => {
    const f = await fixture();
    const http = await httpFixture({ sessionful: true });
    const id = await f.client.save({
      name: "Recoverable HTTP fixture",
      transport: "http",
      url: http.base + "/mcp",
    });
    const scope = { projectId: "project-a" };
    await f.client.connect(id, scope);
    http.expire();
    const expired = await pendingTool(f.manager);
    await expired.approve();
    expect(await expired.result).not.toContain("HTTP result");
    await vi.waitFor(async () => {
      expect(
        http.requests.filter(({ method }) => method === "initialize"),
      ).toHaveLength(2);
      expect((await catalog(f.tools)).definitions).toHaveLength(1);
    });
    const subsequent = await pendingTool(f.manager);
    await subsequent.approve();
    expect(await subsequent.result).toContain("HTTP result");
    expect(
      http.requests.filter(({ method }) => method === "tools/call"),
    ).toEqual([
      { method: "tools/call", sessionId: "session-1" },
      { method: "tools/call", sessionId: "session-2" },
    ]);
  });
  it("cancels only a disabled scope while another scope's approval remains usable", async () => {
    const f = await fixture(),
      id = await f.create();
    await f.client.connect(id, { projectId: "project-a" });
    await f.client.connect(id, { projectId: "project-b" });
    const aLease = await f.client.snapshot({ projectId: "project-a" }),
      bLease = await f.client.snapshot({ projectId: "project-b" });
    const b = await pendingTool(f.manager, request("project-b", "session-b"), {
      value: "B remains valid",
    });
    const a = await pendingTool(f.manager, request(), { stall: true });
    const pid = JSON.parse((await readFile(f.log, "utf8")).split("\n")[0]!)
      .pid as number;
    await a.approve();
    await waitFor(async () =>
      (await readFile(f.log, "utf8")).includes('"tools/call"'),
    );
    await f.client.disconnect(id, { projectId: "project-a" });
    expect(await a.result).toMatch(/cancel|abort|unavailable|scope|catalog/i);
    expect(aLease.signal.aborted).toBe(true);
    expect(bLease.signal.aborted).toBe(false);
    await b.approve();
    expect(await b.result).toContain("B remains valid");
    expect(running(pid)).toBe(true);
    expect((await catalog(f.tools, request("project-a"))).definitions).toEqual(
      [],
    );
    expect(
      (await catalog(f.tools, request("project-b", "session-b"))).definitions,
    ).toHaveLength(1);
    await f.client.disconnect(id, { projectId: "project-b" });
    await waitFor(() => !running(pid));
  });
  it("revokes caller configuration snapshots and releases real resources on provider deactivation", async () => {
    const f = await fixture();
    const id = await f.create();
    await f.client.connect(id);
    const snapshot = await f.client.snapshot();
    const pid = JSON.parse((await readFile(f.log, "utf8")).split("\n")[0]!)
      .pid as number;
    f.enabled.delete("example.consumer");
    await f.runtime.reconcile(f.enabled, {});
    expect(snapshot.signal.aborted).toBe(true);
    expect(running(pid)).toBe(true);
    f.enabled.delete("yomni.connectors");
    await f.runtime.reconcile(f.enabled, {});
    await waitFor(() => !running(pid));
  });
  it("runs PKCE sign-in through the declared shell and stores only encrypted OAuth credentials", async () => {
    const f = await fixture();
    const http = await httpFixture();
    f.browser.mockImplementation(async (url: string) => {
      const params = new URL(url).searchParams;
      expect(params.get("code_challenge_method")).toBe("S256");
      const callback = params.get("redirect_uri")!;
      expect((await fetch(callback + "?state=wrong&code=test")).status).toBe(
        400,
      );
      await fetch(callback + "?state=" + params.get("state") + "&code=test");
    });
    const id = await f.client.save({
      name: "OAuth fixture",
      transport: "http",
      url: http.base + "/mcp",
      oauth: { clientId: "public-client" },
    });
    await f.client.login(id, { projectId: "project-a" });
    expect(http.grants[0]?.get("code_verifier")).toBeTruthy();
    expect(http.authorizations).toContain("Bearer private-oauth-token");
    expect(
      (await f.client.list({ projectId: "project-a" }))[0]?.authState,
    ).toBe("signed-in");
    expect(
      await readFile(join(f.root, "yomni.connectors", "oauth.json"), "utf8"),
    ).not.toContain("private-oauth-token");
    expect(
      JSON.stringify(await f.client.list({ projectId: "project-a" })),
    ).not.toContain("private-refresh-token");
    const snapshot = await f.client.snapshot({ projectId: "project-a" });
    await f.client.logout(id);
    expect(snapshot.signal.aborted).toBe(true);
    expect(
      (await f.client.list({ projectId: "project-a" }))[0]?.authState,
    ).toBe("signed-out");
  });
  it("refreshes during read-only preflight and reports signed-out tools without invoking them or a browser", async () => {
    const { manager, http, id, browser, tools } = await signedInToolFixture();
    const delivered = () =>
      http.requests.filter(({ method }) => method === "tools/call");
    const run = async () => {
      const pending = await pendingTool(manager);
      await pending.approve();
      return pending.result;
    };

    http.failPing(401);
    expect(await run()).toContain("HTTP result");
    expect(http.grants.at(-1)?.get("grant_type")).toBe("refresh_token");
    expect(http.authorizations).toContain("Bearer private-oauth-refreshed");
    expect(delivered()).toHaveLength(1);

    for (const status of [403, 503]) {
      http.failPing(status);
      const unavailable = JSON.parse(await run());
      expect(unavailable.error).toContain("Could not verify this connector");
      expect(unavailable.toolSetup).toBeUndefined();
      expect(delivered()).toHaveLength(1);
    }

    http.failPing(401, false);
    expect(JSON.parse(await run())).toEqual({
      error: "Sign in to this connector before running this tool.",
      code: "TOOL_SETUP_REQUIRED",
      toolSetup: { kind: "sign-in", page: `instance:${id}` },
    });
    expect(delivered()).toHaveLength(1);
    expect(browser).toHaveBeenCalledTimes(1);
    expect(
      (await catalog(tools, request("project-b", "session-b"))).definitions,
    ).toHaveLength(0);
  });

  it("uses the existing OAuth tool path when a connector explicitly does not support ping", async () => {
    const { manager, http, browser } = await signedInToolFixture();
    http.skipPing();
    const call = await pendingTool(manager);
    await call.approve();
    expect(await call.result).toContain("HTTP result");
    expect(
      http.requests.filter(({ method }) => method === "tools/call"),
    ).toHaveLength(1);
    expect(browser).toHaveBeenCalledTimes(1);
  });

  it.each([
    { transport: "http", status: 401 },
    { transport: "http", status: 403 },
    { transport: "sse", status: 401 },
  ] as const)(
    "keeps $transport $status after tool dispatch outcome-unknown without replay or a setup action",
    async ({ transport, status }) => {
      const { manager, http, browser } = await signedInToolFixture(transport);
      http.failTool(status);
      const pending = await pendingTool(manager);
      await pending.approve();
      const result = JSON.parse(await pending.result);
      expect(result.error).toContain("MCP_RESULT_UNAVAILABLE:");
      expect(result.toolSetup).toBeUndefined();
      expect(
        http.requests.filter(({ method }) => method === "ping"),
      ).toHaveLength(1);
      expect(
        http.requests.filter(({ method }) => method === "tools/call"),
      ).toHaveLength(1);
      expect(http.grants.map((grant) => grant.get("grant_type"))).toEqual([
        "authorization_code",
      ]);
      expect(browser).toHaveBeenCalledTimes(1);
    },
  );
});
