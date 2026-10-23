import { createServer, type ServerResponse } from "node:http";
import { once } from "node:events";
import { expect, it } from "vitest";
import { ToolRegistry } from "@modera/agent-host";
import { McpConnection } from "../apps/desktop/src/main/mcp/mcp-connection";
import { parseMcpSource } from "../apps/desktop/src/main/mcp/mcp-config";

it("imports explicit SSE and OAuth configuration", () => {
  expect(
    parseMcpSource(
      JSON.stringify({
        mcpServers: {
          old: {
            type: "sse",
            url: "https://example.test/events",
            oauth: { scopes: ["tools"] },
          },
        },
      }),
    )[0],
  ).toMatchObject({ transport: "sse", oauth: { scopes: ["tools"] } });
});

it("discovers and invokes legacy SSE tools with headers on both channels", async () => {
  let events: ServerResponse | undefined;
  const headers: unknown[] = [];
  const server = createServer(async (req, res) => {
    headers.push(req.headers.authorization);
    if (req.method === "GET") {
      events = res;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("event: endpoint\ndata: /messages\n\n");
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    res.writeHead(202).end();
    if (request.id === undefined) return;
    const result =
      request.method === "initialize"
        ? {
            protocolVersion: "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: { name: "legacy", version: "1" },
          }
        : request.method === "tools/list"
          ? { tools: [{ name: "echo", inputSchema: { type: "object" } }] }
          : { content: [{ type: "text", text: "legacy-response" }] };
    events!.write(
      `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: request.id, result })}\n\n`,
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const registry = new ToolRegistry();
  const connection = new McpConnection(
    {
      id: "legacy",
      name: "Legacy",
      transport: "sse",
      url: `http://127.0.0.1:${(server.address() as { port: number }).port}/events`,
      headers: { Authorization: "Bearer test" },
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
    ).toMatchObject({ content: [{ text: "legacy-response" }] });
    expect(headers.length).toBeGreaterThan(2);
    expect(headers.every((value) => value === "Bearer test")).toBe(true);
    await connection.close();
    expect(registry.listAvailable(new Set(["pal.network.fetch"]))).toEqual([]);
  } finally {
    await connection.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
