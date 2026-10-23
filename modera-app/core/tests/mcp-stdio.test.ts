import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ToolRegistry } from "@modera/agent-host";
import { McpConnection } from "../apps/desktop/src/main/mcp/mcp-connection";
import { McpService } from "../apps/desktop/src/main/mcp/mcp-service";
import { PluginConfigStore } from "../apps/desktop/src/main/plugins/plugin-config-store";
import { parseMcpSource } from "../apps/desktop/src/main/extensions/mcp-source";

const server = String.raw`
const readline = require("node:readline");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  const result = request.method === "initialize"
    ? { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } }
    : request.method === "tools/list"
      ? { tools: [{ name: "echo", inputSchema: { type: "object" } }] }
      : { content: [{ type: "text", text: process.env.MCP_TEST + "|" + process.cwd() }] };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
});
`;

it("starts stdio with arguments, environment and cwd, then revokes tools on close", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-stdio-"));
  const registry = new ToolRegistry();
  const connection = new McpConnection(
    {
      id: "local",
      name: "Local",
      transport: "stdio",
      command: process.execPath,
      args: ["-e", server],
      cwd: root,
      env: { ELECTRON_RUN_AS_NODE: "1", MCP_TEST: "passed" },
    },
    registry,
    () => {},
  );
  try {
    expect(await connection.open()).toEqual(["echo"]);
    const tool = registry.entries()[0]!;
    const result = await tool.contribution.execute(
      {},
      { sessionId: "s", runId: "r", signal: new AbortController().signal },
    );
    expect(result).toMatchObject({ content: [{ text: "passed|" + root }] });
    await connection.close();
    expect(registry.entries()).toHaveLength(0);
  } finally {
    await connection.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("isolates invalid URLs and reconnects an enabled stdio server after editing", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-config-"));
  const file = join(root, "config.yml");
  const registry = new ToolRegistry();
  const config = new PluginConfigStore(file, () => {
    throw new Error("No plugins");
  });
  const mcp = new McpService(registry, config);
  try {
    await writeFile(
      file,
      "version: 1\nprofiles:\n  default:\n    mcp:\n      broken:\n        name: Broken\n        url: not-a-url\n",
    );
    await config.initialize();
    expect(await mcp.list()).toEqual([
      expect.objectContaining({ name: "Broken", state: "error" }),
    ]);
    await writeFile(
      file,
      "version: 1\nprofiles:\n  default:\n    mcp:\n      broken:\n        name: Broken\n        command: node\n        args: wrong-type\n        unsupported: true\n",
    );
    expect(await mcp.list()).toEqual([
      expect.objectContaining({ name: "Broken", state: "error" }),
    ]);
    await mcp.save({ id: "broken", name: "Repaired", command: "node" });
    expect((await mcp.list())[0]).toMatchObject({
      name: "Repaired",
      state: "disconnected",
    });
    const local = {
      id: "local",
      name: "Local",
      transport: "stdio" as const,
      command: process.execPath,
      args: ["-e", server],
      env: { ELECTRON_RUN_AS_NODE: "1", MCP_TEST: "first" },
    };
    await mcp.save(local);
    await mcp.connect("local");
    expect(registry.entries()).toHaveLength(1);
    await mcp.save({ ...local, env: { ...local.env, MCP_TEST: "second" } });
    expect((await mcp.list()).find((item) => item.id === "local")?.state).toBe(
      "connected",
    );
    const result = await registry
      .entries()[0]!
      .contribution.execute(
        {},
        { sessionId: "s", runId: "r", signal: new AbortController().signal },
      );
    expect(result).toMatchObject({
      content: [{ text: expect.stringContaining("second|") }],
    });
    await mcp.close();
    expect(registry.entries()).toHaveLength(0);
  } finally {
    await mcp.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("validates a complete import before writing any servers", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-import-"));
  const config = new PluginConfigStore(join(root, "config.yml"), () => {
    throw new Error("No plugins");
  });
  const mcp = new McpService(new ToolRegistry(), config);
  try {
    await config.initialize();
    await expect(
      mcp.importConfigs([
        { name: "valid", command: "node" },
        { name: "invalid", url: "not-a-url" },
      ]),
    ).rejects.toThrow();
    expect(await mcp.list()).toEqual([]);
    await mcp.importConfigs(
      parseMcpSource(
        '{"mcpServers":{"local":{"command":"node","args":["server.js"]}}}',
      ),
    );
    expect(await mcp.list()).toEqual([
      expect.objectContaining({
        name: "local",
        transport: "stdio",
        args: ["server.js"],
        enabled: false,
      }),
    ]);
  } finally {
    await mcp.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("accepts common import shapes and retains disabled flags", () => {
  for (const input of [
    { mcpServers: { local: { command: "node", disabled: true } } },
    { servers: { local: { command: "node", disabled: true } } },
    { local: { command: "node", disabled: true } },
    { name: "local", command: "node", disabled: true },
  ])
    expect(parseMcpSource(JSON.stringify(input))[0]).toMatchObject({
      name: "local",
      transport: "stdio",
      enabled: false,
    });
});

it("times out a silent child and leaves no tools registered", async () => {
  const registry = new ToolRegistry();
  const connection = new McpConnection(
    {
      id: "silent",
      name: "Silent",
      transport: "stdio",
      command: process.execPath,
      args: ["-e", "setInterval(() => {}, 1000)"],
      env: { ELECTRON_RUN_AS_NODE: "1" },
      startupTimeoutMs: 150,
    },
    registry,
    () => {},
  );
  try {
    await expect(connection.open()).rejects.toThrow();
    expect(registry.entries()).toHaveLength(0);
  } finally {
    await connection.close();
  }
});
