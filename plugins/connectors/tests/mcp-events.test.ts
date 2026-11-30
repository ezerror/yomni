import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { McpEventsHttp } from "../src/mcp-events";

const extension = "io.modelcontextprotocol/events";
const subscription = "io.modelcontextprotocol/subscriptionId";
const descriptor = {
  name: "release.published",
  delivery: ["push"],
  inputSchema: {
    type: "object",
    properties: { label: { type: "string", "x-mcp-header": "Label" } },
  },
  payloadSchema: { type: "object" },
};
type Request = {
  jsonrpc: string;
  id: string;
  method: string;
  params: Record<string, unknown>;
};

it("discovers, pages, and reads correlated modern SSE with replay metadata over loopback", async () => {
  const requests: {
    body: Request;
    headers: Record<string, string | string[] | undefined>;
  }[] = [];
  const server = createServer(async (incoming, response) => {
    const chunks: Buffer[] = [];
    for await (const value of incoming) chunks.push(value);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Request;
    requests.push({ body, headers: incoming.headers });
    const finish = (result: Record<string, unknown>) => {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: { resultType: "complete", ...result },
        }),
      );
    };
    if (body.method === "server/discover")
      return finish({
        supportedVersions: ["2026-07-28"],
        capabilities: { extensions: { [extension]: {} } },
      });
    if (body.method === "events/list")
      return finish(
        body.params.cursor
          ? { events: [descriptor] }
          : { events: [], nextCursor: "page-2" },
      );

    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const send = (name: string, params: Record<string, unknown>) =>
      response.write(
        "data: " +
          JSON.stringify({
            jsonrpc: "2.0",
            method: "notifications/events/" + name,
            params: { ...params, _meta: { [subscription]: body.id } },
          }) +
          "\r\n\r\n",
      );
    response.write(": release fixture\r\n\r\n");
    send("active", { cursor: "before", truncated: true, heartbeatMs: 3_000 });
    send("event", {
      eventId: "stable",
      name: descriptor.name,
      timestamp: "2026-11-30T12:00:00Z",
      data: { title: "发布" },
      cursor: "after-event",
    });
    send("heartbeat", { cursor: "after-heartbeat" });
    response.end(
      "data: " +
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: { resultType: "complete" },
        }) +
        "\r\n\r\n",
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const url =
      "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/mcp";
    const client = new McpEventsHttp((init) =>
      fetch(url, { ...init, method: "POST" }),
    );
    const { signal } = new AbortController();
    const list = await client.list(signal);
    expect(list).toEqual([descriptor]);
    const frames = [];
    for await (const frame of client.stream(
      { event: list[0]!, arguments: { label: "中文" }, cursor: "saved" },
      signal,
    ))
      frames.push(frame);
    expect(frames).toEqual([
      { kind: "active", cursor: "before", truncated: true, heartbeatMs: 3000 },
      {
        kind: "event",
        event: {
          eventId: "stable",
          name: descriptor.name,
          timestamp: "2026-11-30T12:00:00Z",
          data: { title: "发布" },
          cursor: "after-event",
        },
      },
      { kind: "heartbeat", cursor: "after-heartbeat" },
    ]);
    expect(requests.map(({ body }) => body.method)).toEqual([
      "server/discover",
      "events/list",
      "events/list",
      "events/stream",
    ]);
    expect(requests[3]?.headers).toMatchObject({
      "mcp-method": "events/stream",
      "mcp-name": descriptor.name,
      "mcp-protocol-version": "2026-07-28",
      "mcp-param-label": "=?base64?5Lit5paH?=",
    });
    expect(requests[3]?.body.params).toMatchObject({
      cursor: "saved",
      _meta: {
        "io.modelcontextprotocol/clientCapabilities": {
          extensions: { [extension]: {} },
        },
      },
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it("does not send Events messages to a source that never advertised the extension", async () => {
  const calls: string[] = [];
  const client = new McpEventsHttp(async ({ body }) => {
    const request = JSON.parse(body) as Request;
    calls.push(request.method);
    return Response.json({
      jsonrpc: "2.0",
      id: request.id,
      result: {
        resultType: "complete",
        supportedVersions: ["2026-07-28"],
        capabilities: {},
      },
    });
  });
  expect(await client.list(new AbortController().signal)).toEqual([]);
  expect(calls).toEqual(["server/discover"]);
});

it("rejects mismatched subscriptions without delivering their data", async () => {
  const client = new McpEventsHttp(async ({ body }) => {
    const request = JSON.parse(body) as Request;
    if (request.method === "server/discover")
      return Response.json({
        jsonrpc: "2.0",
        id: request.id,
        result: {
          resultType: "complete",
          supportedVersions: ["2026-07-28"],
          capabilities: { extensions: { [extension]: {} } },
        },
      });
    return new Response(
      "data: " +
        JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/events/active",
          params: {
            cursor: null,
            truncated: false,
            heartbeatMs: 3000,
            _meta: { [subscription]: "another" },
          },
        }) +
        "\n\n",
      { headers: { "Content-Type": "text/event-stream" } },
    );
  });
  const stream = client.stream(
    {
      event: { ...descriptor, delivery: ["push"] },
      arguments: {},
      cursor: null,
    },
    new AbortController().signal,
  );
  await expect(stream.next()).rejects.toThrow("another subscription");
});
