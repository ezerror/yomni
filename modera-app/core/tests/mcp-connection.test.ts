import { createServer } from "node:http";
import { once } from "node:events";
import { expect, it } from "vitest";
import { ToolRegistry } from "@modera/agent-host";
import { McpConnection } from "../apps/desktop/src/main/mcp/mcp-connection";

it("discovers and invokes HTTP MCP tools, and revokes them on disconnect", async () => {
  const server = createServer(async (req, res) => {
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    if (req.headers.authorization !== "Bearer regression-test") {
      res.writeHead(401).end();
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body) as { id?: number; method: string };
    if (request.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    const result =
      request.method === "initialize"
        ? {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "fake", version: "1" },
          }
        : request.method === "tools/list"
          ? { tools: [{ name: "echo", inputSchema: { type: "object" } }] }
          : { content: [{ type: "text", text: "hello" }] };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as { port: number };
  const registry = new ToolRegistry();
  const connection = new McpConnection(
    {
      id: "test",
      name: "Test",
      headers: { Authorization: "Bearer regression-test" },
      url: `http://127.0.0.1:${address.port}/mcp`,
    },
    registry,
    () => {},
  );
  try {
    expect(await connection.open()).toEqual(["echo"]);
    const [tool] = registry.listAvailable(new Set(["pal.network.fetch"]));
    expect(
      await tool!.contribution.execute(
        {},
        { sessionId: "s", runId: "r", signal: new AbortController().signal },
      ),
    ).toMatchObject({ content: [{ text: "hello" }] });
    await connection.close();
    expect(registry.listAvailable(new Set(["pal.network.fetch"]))).toEqual([]);
  } finally {
    await connection.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
