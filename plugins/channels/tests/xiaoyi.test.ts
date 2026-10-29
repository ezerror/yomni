import { once } from "node:events";
import { WebSocketServer, WebSocket } from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createXiaoyiAdapter,
  parseXiaoyiMessage,
  xiaoyiArtifact,
  xiaoyiAuthHeaders,
} from "../src/adapters/xiaoyi.js";
import type {
  ChannelAccount,
  ChannelAdapterHost,
  ChannelMessage,
} from "../src/types.js";

const account = (url = "ws://127.0.0.1:1"): ChannelAccount => ({
  id: "xiaoyi",
  name: "XiaoYi",
  kind: "xiaoyi",
  enabled: true,
  projectId: "project",
  selection: {} as ChannelAccount["selection"],
  fields: {
    ak: "access",
    sk: "secret",
    agent_id: "agent",
    ws_url: url,
    ws_url_backup: "",
  },
  responseMode: "stream",
  showThinking: false,
  showToolHints: false,
});
const resources: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of resources.splice(0).reverse()) await cleanup();
});

describe("XiaoYi A2A", () => {
  it("matches the vendor HMAC header vector and envelope schema", () => {
    expect(
      xiaoyiAuthHeaders("access", "secret", "agent", "1793250000000"),
    ).toEqual({
      "x-access-key": "access",
      "x-sign": "9IGhv8E7F+ul4oc9e1QOO4Uc06wpHNZ0MXww9n/urwU=",
      "x-ts": "1793250000000",
      "x-agent-id": "agent",
    });
    const envelope = xiaoyiArtifact(
      "agent",
      "session",
      "task",
      "request",
      [{ kind: "text", text: "hi" }],
      true,
    );
    expect(JSON.parse(String(envelope.msgDetail))).toMatchObject({
      jsonrpc: "2.0",
      id: "request",
      result: {
        taskId: "task",
        append: true,
        final: true,
        kind: "artifact-update",
      },
    });
    const parsed = parseXiaoyiMessage({
      id: "request",
      params: {
        id: "task",
        sessionId: "session",
        message: {
          parts: [
            { kind: "text", text: "hello" },
            {
              kind: "file",
              file: {
                name: "sample.png",
                mimeType: "image/png",
                bytes: Buffer.from("image").toString("base64"),
              },
            },
          ],
        },
      },
    });
    expect(parsed).toMatchObject({
      conversationId: "session",
      text: "hello",
      metadata: { task_id: "task" },
      attachments: [
        { name: "sample.png", kind: "image", data: Buffer.from("image") },
      ],
    });
  });

  it("authenticates a real local socket, deduplicates requests and appends only new response text", async () => {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(server, "listening");
    resources.push(
      () =>
        new Promise<void>((resolve) => {
          for (const client of server.clients) client.terminate();
          server.close(() => resolve());
        }),
    );
    const url = `ws://127.0.0.1:${(server.address() as { port: number }).port}`;
    const messages: Record<string, unknown>[] = [];
    let socket!: WebSocket;
    server.on("connection", (client, request) => {
      socket = client;
      expect(request.headers["x-agent-id"]).toBe("agent");
      client.on("message", (data) =>
        messages.push(JSON.parse(data.toString())),
      );
    });
    const received: ChannelMessage[] = [];
    const ports: ChannelAdapterHost = {
      signal: new AbortController().signal,
      receive: vi.fn(async (message) => {
        received.push(message);
      }),
      control: vi.fn(async () => {}),
      status: vi.fn(),
    };
    const adapter = createXiaoyiAdapter(account(url), ports);
    resources.push(() => adapter.stop());
    await adapter.start();
    await vi.waitFor(() =>
      expect(messages[0]).toMatchObject({ msgType: "clawd_bot_init" }),
    );
    const inbound = {
      id: "request",
      method: "message/stream",
      params: {
        id: "task",
        sessionId: "session",
        message: { parts: [{ kind: "text", text: "hello" }] },
      },
    };
    socket.send(JSON.stringify(inbound));
    socket.send(JSON.stringify(inbound));
    await vi.waitFor(() => expect(received).toHaveLength(1));
    await adapter.send(received[0], {
      key: "run",
      text: "hello",
      final: false,
    });
    await adapter.send(received[0], {
      key: "run",
      text: "hello world",
      final: true,
    });
    await vi.waitFor(() =>
      expect(
        messages.filter((item) => item.msgType === "agent_response"),
      ).toHaveLength(4),
    );
    const responses = messages
      .filter((item) => item.msgType === "agent_response")
      .map((item) => JSON.parse(String(item.msgDetail)));
    expect(responses[0].result.artifact.parts[0].text).toBe("hello");
    expect(responses[1].result.artifact.parts[0].text).toBe(" world");
    expect(responses[2].result.status.state).toBe("completed");
    expect(responses[3].result.final).toBe(true);
    socket.send(
      JSON.stringify({
        id: "cancel",
        method: "tasks/cancel",
        params: { sessionId: "session" },
      }),
    );
    await vi.waitFor(() =>
      expect(ports.control).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: "session" }),
        "cancel",
      ),
    );
    await vi.waitFor(() => expect(messages).toHaveLength(6));
    expect(JSON.parse(String(messages[5].msgDetail)).result.status.state).toBe(
      "canceled",
    );
    await adapter.stop();
    expect(ports.receive).toHaveBeenCalledTimes(1);
  });

  it("acknowledges cancellation only after the host actually cancels", async () => {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(server, "listening");
    resources.push(
      () =>
        new Promise<void>((resolve) => {
          for (const client of server.clients) client.terminate();
          server.close(() => resolve());
        }),
    );
    let socket!: WebSocket;
    const messages: Record<string, unknown>[] = [];
    server.on("connection", (client) => {
      socket = client;
      client.on("message", (data) =>
        messages.push(JSON.parse(data.toString())),
      );
    });
    let finish!: () => void;
    const control = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const adapter = createXiaoyiAdapter(
      account(`ws://127.0.0.1:${(server.address() as { port: number }).port}`),
      {
        signal: new AbortController().signal,
        receive: async () => {},
        control,
        status: () => {},
      },
    );
    resources.push(() => adapter.stop());
    await adapter.start();
    socket.send(
      JSON.stringify({
        id: "reset",
        method: "clearContext",
        params: { sessionId: "session" },
      }),
    );
    await vi.waitFor(() => expect(control).toHaveBeenCalledOnce());
    expect(
      messages.filter((item) => item.msgType === "agent_response"),
    ).toHaveLength(0);
    finish();
    await vi.waitFor(() =>
      expect(
        messages.filter((item) => item.msgType === "agent_response"),
      ).toHaveLength(1),
    );
  });
});
