import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { McpConnection } from "../src/mcp-connection";
import { parseMcpSource } from "../src/mcp-config";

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
  const root = await mkdtemp(join(tmpdir(), "yomni-stdio-"));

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
    () => {},
  );
  try {
    expect(
      await connection.open(new AbortController().signal, () => true),
    ).toEqual(["echo"]);
    const tool = connection.tools()[0]!;
    const result = await tool.execute(
      {},
      { sessionId: "s", runId: "r", signal: new AbortController().signal },
    );
    expect(result).toMatchObject({ content: [{ text: "passed|" + root }] });
    await connection.close();
    expect(connection.tools()).toHaveLength(0);
  } finally {
    await connection.close();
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
    () => {},
  );
  try {
    await expect(
      connection.open(new AbortController().signal, () => true),
    ).rejects.toThrow();
    expect(connection.tools()).toHaveLength(0);
  } finally {
    await connection.close();
  }
});
