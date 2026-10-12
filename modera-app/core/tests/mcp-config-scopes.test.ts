import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { ToolRegistry, ToolExecutor } from "@modera/agent-host";
import { PluginConfigStore } from "../apps/desktop/src/main/plugins/plugin-config-store";
import { McpService } from "../apps/desktop/src/main/mcp/mcp-service";

it("uses one MCP transport while isolating tool availability across independent workspaces", async () => {
  let calls = 0;
  let started!: () => void, release!: () => void;
  const initializing = new Promise<void>((resolve) => {
    started = resolve;
  });
  const handshake = new Promise<void>((resolve) => {
    release = resolve;
  });
  const server = createServer(async (req, res) => {
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    let body = "";
    for await (const part of req) body += part;
    const request = JSON.parse(body);
    if (request.method === "initialize") {
      started();
      await handshake;
    }
    if (request.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    const result =
      request.method === "initialize"
        ? {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "scopes", version: "1" },
          }
        : request.method === "tools/list"
          ? { tools: [{ name: "echo", inputSchema: { type: "object" } }] }
          : { content: [{ type: "text", text: `scoped-${++calls}` }] };
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const root = await mkdtemp(join(tmpdir(), "modera-mcp-scopes-"));
  const registry = new ToolRegistry();
  const config = new PluginConfigStore(
    join(root, "config.yml"),
    () => {
      throw new Error("No plugin parameters");
    },
    { projectPath: async (_, sessionId) => join(root, sessionId!) },
  );
  const mcp = new McpService(join(root, "mcp.json"), registry, config);
  try {
    await config.initialize();
    await config.refresh("independent", "a");
    await config.refresh("independent", "b");
    await mcp.initialize();
    await mcp.save({
      id: "docs",
      name: "Docs",
      url: `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`,
    });
    const a = { projectId: "independent", sessionId: "a" },
      b = { projectId: "independent", sessionId: "b" };
    const connecting = mcp.connect("docs", a);
    await initializing;
    await mcp.refreshConfiguration();
    release();
    await connecting;
    const executor = new ToolExecutor(registry, async () => true);
    const context = (scope: typeof a) => ({
      ...scope,
      runId: "r",
      signal: new AbortController().signal,
    });
    const id = registry.entries()[0]!.contribution.definition.id;
    expect(executor.definitions(context(a))).toHaveLength(1);
    expect(executor.definitions(context(b))).toEqual([]);
    expect(
      await executor.execute({ id: "own", name: id, input: {} }, context(a)),
    ).toContain("scoped-1");
    expect(
      await executor.execute({ id: "other", name: id, input: {} }, context(b)),
    ).toContain("TOOL_UNAVAILABLE");
    expect(calls).toBe(1);
    await mcp.connect("docs");
    await mcp.disconnect("docs", a);
    expect((await mcp.list(a))[0]).toMatchObject({
      enabled: false,
      enabledSource: "project",
      projectOverride: false,
    });
    expect((await mcp.list(b))[0]).toMatchObject({
      enabled: true,
      state: "connected",
    });
    expect(executor.definitions(context(b))).toHaveLength(1);
    await mcp.setEnabled("docs", null, a);
    expect((await mcp.list(a))[0]).toMatchObject({
      enabled: true,
      projectOverride: null,
    });
    await mcp.disconnect("docs");
    expect(registry.entries()).toEqual([]);
    expect(
      await readFile(join(root, "a", ".modera", "config.yml"), "utf8"),
    ).not.toContain("url:");
    expect(await readFile(join(root, "config.yml"), "utf8")).toContain("mcp:");
  } finally {
    release();
    await mcp.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

it("migrates global MCP metadata once and does not overwrite malformed configuration", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-mcp-config-"));
  const file = join(root, "config.yml"),
    legacy = join(root, "mcp.json");
  const original = JSON.stringify([
    { id: "docs", name: "Docs", url: "http://127.0.0.1:1/mcp", enabled: false },
  ]);
  const config = new PluginConfigStore(file, () => {
    throw new Error("No parameters");
  });
  const mcp = new McpService(legacy, new ToolRegistry(), config);
  try {
    await writeFile(legacy, original);
    await config.initialize();
    await mcp.initialize();
    expect((await mcp.list())[0]).toMatchObject({ id: "docs", enabled: false });
    expect(await readFile(legacy, "utf8")).toBe(original);
    await mcp.save({
      id: "docs",
      name: "Updated",
      url: "http://127.0.0.1:1/mcp",
    });
    await mcp.initialize();
    expect((await mcp.list())[0]!.name).toBe("Updated");
    const broken = "version: 1\nprofiles: [broken";
    await writeFile(file, broken);
    await expect(mcp.initialize()).resolves.toBeUndefined();
    await expect(
      mcp.save({ name: "Blocked", url: "http://127.0.0.1:1/mcp" }),
    ).rejects.toThrow("Invalid composition");
    expect(await readFile(file, "utf8")).toBe(broken);
  } finally {
    await mcp.close();
    await rm(root, { recursive: true, force: true });
  }
});
