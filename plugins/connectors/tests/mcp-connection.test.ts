import { createServer } from "node:http";
import { once } from "node:events";
import { expect, it } from "vitest";
import { McpConnection } from "../src/mcp-connection";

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

  const connection = new McpConnection(
    {
      id: "test",
      name: "Test",
      headers: { Authorization: "Bearer regression-test" },
      url: `http://127.0.0.1:${address.port}/mcp`,
    },
    () => {},
  );
  try {
    expect(
      await connection.open(new AbortController().signal, () => true),
    ).toEqual(["echo"]);
    const [tool] = connection.tools();
    expect(
      await tool!.execute(
        {},
        { sessionId: "s", runId: "r", signal: new AbortController().signal },
      ),
    ).toMatchObject({ content: [{ text: "hello" }] });
    await connection.close();
    expect(connection.tools()).toEqual([]);
  } finally {
    await connection.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it("distinguishes server errors, invalid output and unavailable responses without replaying calls", async () => {
  const outcomes = [
    {
      content: [{ type: "text", text: "ok" }],
      structuredContent: { value: "ok", toolSetup: "ordinary tool data" },
      toolSetup: { kind: "sign-in", page: "instance:untrusted" },
      code: "TOOL_SETUP_REQUIRED",
      serverField: "preserved",
    },
    {
      content: [{ type: "text", text: "partial text" }],
      structuredContent: { value: 7 },
    },
    {
      content: [{ type: "text", text: "service rejected the request" }],
      isError: true,
      code: "PROVIDER_ERROR",
    },
  ];
  let calls = 0;
  const server = createServer(async (req, res) => {
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const { id, method } = JSON.parse(body) as { id?: number; method: string };
    if (id === undefined) {
      res.writeHead(202).end();
      return;
    }
    let result: unknown;
    if (method === "initialize") {
      result = {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "fake", version: "1" },
      };
    } else if (method === "tools/list") {
      result = {
        tools: [
          {
            name: "structured",
            inputSchema: { type: "object" },
            outputSchema: {
              type: "object",
              properties: { value: { type: "string" } },
              required: ["value"],
            },
          },
        ],
      };
    } else {
      result = outcomes[calls++];
      if (!result) {
        res.writeHead(502).end();
        return;
      }
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  const connection = new McpConnection(
    { id: "test", name: "Test", url: `http://127.0.0.1:${port}/mcp` },
    () => {},
  );
  try {
    const signal = new AbortController().signal;
    await connection.open(signal, () => true);
    const [tool] = connection.tools();
    const execute = () =>
      tool!.execute({}, { sessionId: "s", runId: "r", signal });
    expect(await execute()).toEqual({
      content: outcomes[0]!.content,
      structuredContent: outcomes[0]!.structuredContent,
      serverField: "preserved",
    });
    expect(await execute()).toMatchObject({
      content: outcomes[1]!.content,
      mcpOutcome: "invalid-output",
      isError: true,
    });
    expect(await execute()).toEqual({
      ...outcomes[2],
      mcpOutcome: "server-error",
    });
    await expect(execute()).rejects.toThrow("MCP_RESULT_UNAVAILABLE:");
    expect(calls).toBe(4);
  } finally {
    await connection.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
