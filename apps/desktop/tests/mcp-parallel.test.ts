import { createServer } from "node:http";
import { once } from "node:events";
import { expect, it } from "vitest";
import { ToolExecutor, ToolRegistry } from "@anypal/agent-host";
import { McpConnection } from "../src/main/mcp/mcp-connection";
import type { RunId, SessionId } from "@anypal/contracts";

it("preserves MCP descriptions and read metadata, and executes declared read tools concurrently", async () => {
  let release!: () => void;
  const bothStarted = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started: string[] = [];
  const description =
    "Notion search guidance. ".repeat(150) + "KEEP_THE_FINAL_RULE";
  const server = createServer(async (req, res) => {
    if (req.method !== "POST") return void res.writeHead(405).end();
    let body = "";
    for await (const part of req) body += part;
    const value = JSON.parse(body);
    if (value.id === undefined) return void res.writeHead(202).end();
    let result;
    if (value.method === "initialize")
      result = {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "fixture", version: "1" },
      };
    else if (value.method === "tools/list")
      result = {
        tools: [
          ...["search", "recent"].map((name) => ({
            name,
            description,
            inputSchema: { type: "object" },
            annotations: { readOnlyHint: true },
          })),
          {
            name: "write",
            inputSchema: { type: "object" },
            annotations: { readOnlyHint: false },
          },
          { name: "unknown", inputSchema: { type: "object" } },
        ],
      };
    else {
      started.push(value.params.name);
      if (started.length === 2) release();
      await bothStarted;
      result = { content: [{ type: "text", text: value.params.name }] };
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: value.id, result }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const registry = new ToolRegistry();
  const connection = new McpConnection(
    {
      id: "fixture",
      name: "Notion",
      url: `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`,
      toolTimeoutMs: 1500,
    },
    registry,
    () => {},
  );
  try {
    await connection.open();
    const executor = new ToolExecutor(
      registry,
      async () => true,
      new Set(["pal.network.fetch"]),
    );
    const definitions = executor.definitions();
    const reads = definitions.filter(
      (tool) => tool.concurrency === "independent-read",
    );
    expect(reads).toHaveLength(2);
    expect(
      reads.every((tool) => tool.description.endsWith("KEEP_THE_FINAL_RULE")),
    ).toBe(true);
    expect(
      definitions.filter((tool) => tool.concurrency === undefined),
    ).toHaveLength(2);
    const context = {
      sessionId: "s" as SessionId,
      runId: "r" as RunId,
      signal: AbortSignal.timeout(4000),
    };
    const results = await Promise.all(
      reads.map((tool, index) =>
        executor.execute(
          { id: `call-${index}`, name: tool.id, input: {} },
          context,
        ),
      ),
    );
    expect(results.map((result) => JSON.parse(result).content[0].text)).toEqual(
      reads.map((tool) => tool.title.split(" / ")[1]),
    );
    expect(started.sort()).toEqual(["recent", "search"]);
  } finally {
    release();
    await connection.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
