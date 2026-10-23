import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ToolRegistry, ToolExecutor } from "@modera/agent-host";
import { McpService } from "../apps/desktop/src/main/mcp/mcp-service";
import { parseMcpSource } from "../apps/desktop/src/main/extensions/mcp-source";
import { ExtensionTools } from "../apps/desktop/src/main/extensions/extension-tools";
import { SkillInstaller } from "../apps/desktop/src/main/extensions/skill-installer";
import { AttachmentService } from "../apps/desktop/src/main/extensions/attachment-service";
import { PluginService } from "../apps/desktop/src/main/plugins/plugin-service";
import { ConversationService } from "../apps/desktop/src/main/services/conversation-service";
import { JsonConversationRepository } from "../apps/desktop/src/main/infrastructure/json-conversation-repository";
it("installs MCP JSON through model tools, invokes it, deduplicates it and reconnects on restart", async () => {
  let calls = 0;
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
    const result =
      request.method === "initialize"
        ? {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "test", version: "1" },
          }
        : request.method === "tools/list"
          ? { tools: [{ name: "echo", inputSchema: { type: "object" } }] }
          : { content: [{ type: "text", text: `verified-${++calls}` }] };
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const root = await mkdtemp(join(tmpdir(), "df-mcp-install-"));
  const registry = new ToolRegistry(),
    path = join(root, "mcp.json");
  const plugins = new PluginService(
    join(root, "plugins.json"),
    join(root, "storage"),
    registry,
    [],
  );
  await plugins.initialize();
  const mcp = new McpService(registry, plugins.config);
  const attachments = new AttachmentService(join(root, "attachments"));
  const extension = new ExtensionTools(
    new SkillInstaller(join(root, "skills"), plugins, attachments),
    attachments,
    plugins,
    mcp,
    new ConversationService(
      new JsonConversationRepository(join(root, "sessions")),
    ),
  );
  extension.register(registry);
  const executor = new ToolExecutor(
    registry,
    async () => true,
    new Set(["pal.network.fetch", "pal.storage.write"]),
  );
  const context = {
    projectId: "p",
    sessionId: "s",
    runId: "r",
    signal: new AbortController().signal,
  };
  let restart: McpService | undefined;
  try {
    const source = JSON.stringify({
      mcpServers: {
        demo: {
          url: `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`,
        },
      },
    });
    const resolve = async (id: string) =>
      JSON.parse(
        await executor.execute(
          {
            id,
            name: "extensions_manage",
            input: { action: "resolve", kind: "mcp", source },
          },
          context,
        ),
      );
    const resolved = await resolve("resolve");
    const install = async (planId: string, id: string) =>
      JSON.parse(
        await executor.execute(
          {
            id,
            name: "extensions_manage",
            input: { action: "install", planId },
          },
          context,
        ),
      );
    const result = await install(resolved.plans[0].id, "install");
    expect(result.server).toMatchObject({
      state: "connected",
      tools: ["echo"],
    });
    const tool = executor
      .definitions(context)
      .find((tool) => tool.id.startsWith("mcp_"))!;
    expect(
      await executor.execute({ id: "echo", name: tool.id, input: {} }, context),
    ).toContain("verified-1");
    expect(
      (await install((await resolve("again")).plans[0].id, "duplicate")).status,
    ).toBe("already_installed");
    expect(await mcp.list()).toHaveLength(1);
    await mcp.close();
    restart = new McpService(registry, plugins.config);
    await restart.initialize();
    expect((await restart.list())[0]?.state).toBe("connected");
    await restart.disconnect(result.server.id);
    await restart.close();
    restart = new McpService(registry, plugins.config);
    await restart.initialize();
    expect((await restart.list())[0]?.state).toBe("disconnected");
    // A failed new connection rolls its persisted config back.
    const badPlan = (await extension.execute(
      { action: "resolve", kind: "mcp", source: "http://127.0.0.1:1/mcp" },
      context,
    )) as { plans: { id: string }[] };
    await expect(
      extension.execute(
        { action: "install", planId: badPlan.plans[0]!.id },
        context,
      ),
    ).rejects.toThrow();
    expect(await mcp.list()).toHaveLength(1);
  } finally {
    await restart?.close();
    await mcp.close();
    await plugins.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
it("imports stdio and authenticated HTTP without discarding fields", () => {
  const [local, remote] = parseMcpSource(
    JSON.stringify({
      mcpServers: {
        local: {
          command: "npx",
          args: ["-y", "server"],
          env: { TOKEN: "test" },
        },
        remote: {
          url: "https://example.com/mcp?region=test",
          headers: { Authorization: "Bearer test" },
        },
      },
    }),
  );
  expect(local).toMatchObject({
    transport: "stdio",
    command: "npx",
    args: ["-y", "server"],
    env: { TOKEN: "test" },
  });
  expect(remote).toMatchObject({
    transport: "http",
    headers: { Authorization: "Bearer test" },
  });
});
it("rejects incompatible transports and malformed fields instead of dropping them", () => {
  for (const config of [
    { command: "npx", url: "https://example.com/mcp" },
    { command: "npx", args: "server" },
    { url: "https://example.com/mcp", oauth: { callbackPort: 0 } },
    { url: "https://example.com/mcp", startupTimeoutMs: 0 },
    { type: "unknown", url: "https://example.com/sse" },
  ])
    expect(() =>
      parseMcpSource(JSON.stringify({ mcpServers: { test: config } })),
    ).toThrow();
});
