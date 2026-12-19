// Adapted from octop-gateway 1.0.0 tests/channels/test_{telegram,discord,mqtt}.py.
// Copyright (c) 2026 Octop. MIT; see ../../THIRD_PARTY_NOTICES.
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import {
  createTelegramAdapter,
  parseTelegramMessage,
} from "../../src/adapters/telegram";
import {
  createDiscordAdapter,
  parseDiscordMessage,
} from "../../src/adapters/discord";
import { parseMqttMessage } from "../../src/adapters/mqtt";
import { ChannelRuntime } from "../../src/runtime";
import { ChannelStore } from "../../src/store";
import { normalizeFields, validateAccount } from "../../src/catalog";
import {
  CHANNEL_KINDS,
  type ChannelAccount,
  type ChannelAdapterFactory,
  type ChannelMessage,
} from "../../src/types";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const response = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
function account(
  kind: ChannelAccount["kind"],
  fields: Record<string, unknown> = {},
): ChannelAccount {
  return {
    id: "parity-account",
    kind,
    name: "Parity",
    projectId: "project",
    enabled: true,
    fields: { bot_token: "fake-token", ...fields },
    selection: {
      profileId: "profile",
      model: "model",
      reasoningEffort: "medium",
    },
    responseMode: "stream",
    showThinking: false,
    showToolHints: false,
  };
}
const incoming = (patch: Partial<ChannelMessage> = {}): ChannelMessage => ({
  id: "message",
  conversationId: "200",
  senderId: "10",
  text: "hello",
  group: false,
  mentioned: true,
  ...patch,
});
function rawDiscord(patch: Record<string, unknown> = {}) {
  return {
    id: "1",
    channel_id: "200",
    guild_id: "100",
    author: { id: "10", username: "User 10" },
    content: "<@99> hello",
    mentions: [{ id: "99" }],
    attachments: [],
    type: 0,
    ...patch,
  };
}

async function runtimeFixture(
  kind: ChannelAccount["kind"],
  fields: Record<string, unknown> = {},
) {
  const directory = await mkdtemp(join(tmpdir(), "yomni-chat-parity-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const store = new ChannelStore(join(directory, "channels.json"), {
    protect: async (value) => value,
    unprotect: async (value) => value,
  });
  await store.initialize();
  const saved = await store.save({
    ...account(kind, { host: "broker.test", ...fields }),
    showThinking: true,
    showToolHints: false,
  });
  const replies: string[] = [],
    prompts: string[] = [];
  const factory: ChannelAdapterFactory = () => ({
    start: async () => {},
    stop: async () => {},
    probe: async () => {},
    send: async (_message, reply) => {
      replies.push(reply.text);
    },
  });
  const runtime = new ChannelRuntime(
    store,
    {
      projects: async () => [],
      options: async () => ({ models: [] }),
      create: async () => "session",
      start: async (_account, _session, text) => {
        prompts.push(text);
        return { runId: "run" };
      },
      snapshot: async () => ({
        runId: "run",
        status: "completed",
        text: "answer",
        thinking: "private reasoning",
        toolHints: ["hidden tool hint"],
      }),
      stop: async () => {},
      respond: async () => {},
    },
    Object.fromEntries(CHANNEL_KINDS.map((name) => [name, factory])) as Record<
      ChannelAccount["kind"],
      ChannelAdapterFactory
    >,
    new AbortController().signal,
  );
  cleanups.push(() => runtime.shutdown());
  await runtime.initialize();
  return { runtime, account: saved, replies, prompts };
}

async function discordFixture(
  options: {
    fields?: Record<string, unknown>;
    ready?: boolean;
    identifyCloseCode?: number;
    channelInfo?: Record<string, { type: number; parent_id?: string }>;
    uploadFailure?: boolean;
    fileBytes?: Uint8Array;
  } = {},
) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing gateway port");
  const identifies: Record<string, any>[] = [];
  const resumes: Record<string, any>[] = [];
  server.on("connection", (socket) => {
    socket.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 30000 } }));
    socket.on("message", (raw) => {
      const payload = JSON.parse(raw.toString());
      if (payload.op === 2) {
        identifies.push(payload.d);
        if (options.identifyCloseCode)
          socket.close(
            options.identifyCloseCode,
            "Fixture authentication rejected",
          );
        else if (options.ready !== false)
          socket.send(
            JSON.stringify({
              op: 0,
              t: "READY",
              s: 1,
              d: { session_id: "session" },
            }),
          );
      } else if (payload.op === 6) {
        resumes.push(payload.d);
        socket.send(JSON.stringify({ op: 0, t: "RESUMED", s: 2, d: {} }));
      } else if (payload.op === 1) socket.send(JSON.stringify({ op: 11 }));
    });
  });
  cleanups.push(async () => {
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const sent: { path: string; method: string; body: any }[] = [];
  const fetch = vi.fn(
    async (input: string | URL | Request, init: RequestInit = {}) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/users/@me")) return response({ id: "99", bot: true });
      if (path.endsWith("/gateway/bot"))
        return response({ url: `ws://127.0.0.1:${address.port}` });
      if (/\/channels\/[^/]+$/.test(path)) {
        const id = path.split("/").at(-1)!;
        return response({ id, ...(options.channelInfo?.[id] ?? { type: 0 }) });
      }
      if (path.startsWith("/file"))
        return new Response(options.fileBytes ?? new Uint8Array([1, 2]));
      const body =
        init.body instanceof FormData
          ? init.body
          : init.body
            ? JSON.parse(String(init.body))
            : undefined;
      sent.push({ path, method: init.method || "GET", body });
      if (options.uploadFailure && body instanceof FormData)
        throw new Error("private upload failure with token must not be sent");
      return response({ id: `sent-${sent.length}` });
    },
  );
  vi.stubGlobal("fetch", fetch);
  const controller = new AbortController();
  const received: ChannelMessage[] = [];
  const host = {
    signal: controller.signal,
    status: vi.fn(),
    receive: vi.fn(async (message: ChannelMessage) => {
      received.push(message);
    }),
  };
  const adapter = createDiscordAdapter(
    account("discord", options.fields),
    host,
  );
  cleanups.push(() => adapter.stop());
  const start = async () => {
    await adapter.start();
    await vi.waitFor(() => expect(identifies).toHaveLength(1));
    if (options.ready !== false)
      await vi.waitFor(() =>
        expect(host.status).toHaveBeenCalledWith("connected"),
      );
  };
  const dispatch = (messages: Record<string, unknown>[]) => {
    const socket = [...server.clients][0];
    if (!socket) throw new Error("Missing gateway socket");
    for (const [index, message] of messages.entries())
      socket.send(
        JSON.stringify({
          op: 0,
          t: "MESSAGE_CREATE",
          s: index + 10,
          d: message,
        }),
      );
  };
  return {
    adapter,
    host,
    controller,
    server,
    received,
    sent,
    fetch,
    identifies,
    resumes,
    start,
    dispatch,
  };
}

describe("Octop chat parity", () => {
  it.each(["telegram", "mqtt"] as const)(
    "%s reference config display flags reach real runtime replies",
    async (kind) => {
      const value = await runtimeFixture(kind);
      await value.runtime.receive(value.account, incoming());
      await value.runtime.drain();
      expect(value.replies.at(-1)).toContain("private reasoning");
      expect(value.replies.at(-1)).toContain("answer");
      expect(value.replies.at(-1)).not.toContain("hidden tool hint");
    },
  );

  it("Telegram TestTelegramChannelUnit.test_parse_inbound preserves chat, user and text", () => {
    const message = parseTelegramMessage({
      message: {
        message_id: 99,
        chat: { id: 12345, type: "private" },
        from: { id: 67890 },
        text: "hi telegram",
      },
    })!;
    expect(message.conversationId).toBe("12345");
    expect(message.senderId).toBe("67890");
    expect(message.text).toBe("hi telegram");
  });

  it("MQTT TestMQTTChannelUnit.test_parse_inbound_text preserves device routing and text", () => {
    const message = parseMqttMessage("devices/robot-01/in", "hello mqtt")!;
    expect(message.conversationId).toBe("robot-01");
    expect(message.senderId).toBe("robot-01");
    expect(message.text).toBe("hello mqtt");
    expect(message.metadata).toMatchObject({
      clientId: "robot-01",
      topic: "devices/robot-01/in",
    });
  });

  it("Telegram TestTelegramChannelUnit.test_markdown_to_html sends native HTML and falls back to original text", async () => {
    const calls: Record<string, any>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        calls.push(body);
        if (body.parse_mode && calls.length === 1)
          return response({
            ok: false,
            error_code: 400,
            description: "Bad Request: can't parse entities",
          });
        return response({ ok: true, result: { message_id: calls.length } });
      }),
    );
    const adapter = createTelegramAdapter(account("telegram"), {
      signal: new AbortController().signal,
      receive: async () => {},
      status: () => {},
    });
    cleanups.push(() => adapter.stop());
    await adapter.send(incoming({ threadId: "77" }), {
      text: "**bold** and `code`",
      final: true,
    });
    expect(calls[0]).toMatchObject({
      parse_mode: "HTML",
      text: "<b>bold</b> and <code>code</code>",
      message_thread_id: 77,
    });
    expect(calls[1]).toMatchObject({ text: "**bold** and `code`" });
    expect(calls[1]).not.toHaveProperty("parse_mode");
  });

  it("Discord test_config_and_registration preserves native config defaults, aliases and list values", () => {
    expect(CHANNEL_KINDS).toContain("discord");
    const fields = normalizeFields("discord", {
      bot_token: " t ",
      allowed_channel_ids: "200, 201\n202",
      allowed_user_ids: [10, "11"],
    });
    expect(fields.allow_all_channels).toBe(true);
    expect(fields.allowed_channel_ids).toEqual(["200", "201", "202"]);
    expect(fields.allowed_user_ids?.toString()).toBe("10,11");
    expect(() =>
      validateAccount(account("discord", { bot_token: "" })),
    ).toThrow("credentials");
  });

  it("Discord test_start_waits_ready_and_stop_is_repeatable uses one running gateway and reports READY", async () => {
    const value = await discordFixture({ ready: false });
    await value.start();
    expect(value.host.status).not.toHaveBeenCalledWith("connected");
    await value.adapter.start();
    expect(value.server.clients.size).toBe(1);
    [...value.server.clients][0].send(
      JSON.stringify({ op: 0, t: "READY", s: 1, d: { session_id: "session" } }),
    );
    await vi.waitFor(() =>
      expect(value.host.status).toHaveBeenCalledWith("connected"),
    );
    await value.adapter.stop();
    await value.adapter.stop();
    await vi.waitFor(() => expect(value.server.clients.size).toBe(0));
  });

  it.each(["login_failure", "intents", "network"])(
    "Discord test_connection_errors_fail_probe_without_leaking_secrets handles %s",
    async (mode) => {
      const value = await discordFixture({
        identifyCloseCode: mode === "intents" ? 4014 : undefined,
      });
      if (mode === "login_failure")
        value.fetch.mockResolvedValue(response({}, 401));
      else if (mode === "network")
        value.fetch.mockRejectedValue(
          new Error("fake-token proxy-user:proxy-password"),
        );
      const error = await value.adapter
        .probe()
        .catch((error: unknown) => error);
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).not.toContain("fake-token");
      expect(String(error)).not.toContain("proxy-password");
      if (mode === "intents") expect(value.identifies).toHaveLength(1);
      expect(value.host.status).not.toHaveBeenCalledWith("connected");
      await vi.waitFor(() => expect(value.server.clients.size).toBe(0));
    },
  );

  it("Discord test_timeout_cleans_up_and_does_not_report_success closes its probe", async () => {
    const value = await discordFixture({ ready: false });
    const timeout = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
    const operation = value.adapter.probe().catch((error: unknown) => error);
    await vi.waitFor(() => expect(value.identifies).toHaveLength(1));
    timeout.abort();
    expect(await operation).toBeInstanceOf(Error);
    expect(value.host.status).not.toHaveBeenCalledWith("connected");
    await vi.waitFor(() => expect(value.server.clients.size).toBe(0));
  });

  it("Discord test_cancellation_cleans_up closes a pending probe", async () => {
    const value = await discordFixture({ ready: false });
    const operation = value.adapter.probe().catch((error: unknown) => error);
    await vi.waitFor(() => expect(value.identifies).toHaveLength(1));
    value.controller.abort();
    expect(await operation).toBeInstanceOf(Error);
    await vi.waitFor(() => expect(value.server.clients.size).toBe(0));
  });

  it("Discord test_manager_probe_validates_then_connects leaves no live registration", async () => {
    const value = await discordFixture();
    await value.adapter.probe();
    await vi.waitFor(() => expect(value.server.clients.size).toBe(0));
    expect(value.identifies).toHaveLength(1);
    expect(value.host.receive).not.toHaveBeenCalled();
    const missing = createDiscordAdapter(
      account("discord", { bot_token: "" }),
      value.host,
    );
    await expect(missing.probe()).rejects.toThrow();
    await missing.stop();
  });

  it("Discord test_failed_registration_can_be_retried retries with a new native adapter", async () => {
    const value = await discordFixture();
    value.fetch.mockResolvedValueOnce(response({}, 401));
    await expect(value.adapter.start()).rejects.toThrow();
    await value.adapter.stop();
    const retry = createDiscordAdapter(account("discord"), value.host);
    cleanups.push(() => retry.stop());
    await retry.start();
    await vi.waitFor(() =>
      expect(value.host.status).toHaveBeenCalledWith("connected"),
    );
  });

  it("Discord test_proxy_and_minimal_intents requests only guild, message and message-content intents", async () => {
    const value = await discordFixture();
    await value.start();
    expect(value.identifies[0].intents).toBe(1 | 512 | 4096 | 32768);
    expect(value.identifies[0].intents & (2 | 256)).toBe(0);
    await value.adapter.send(incoming(), { text: "@everyone", final: true });
    expect(value.sent[0].body.allowed_mentions).toEqual({ parse: [] });
  });

  it("Discord test_conversation_routing_separates_channels_threads_and_dms preserves native reply destinations", () => {
    const messages = [
      rawDiscord(),
      rawDiscord({ author: { id: "11" } }),
      rawDiscord({ channel_id: "201" }),
      rawDiscord({ channel_id: "300", parent_id: "200" }),
      rawDiscord({ channel_id: "400", guild_id: undefined }),
    ].map((raw) => parseDiscordMessage(raw, "99")!);
    expect(messages.map((message) => message.conversationId)).toEqual([
      "200",
      "200",
      "201",
      "300",
      "400",
    ]);
    expect(messages.map((message) => message.group)).toEqual([
      true,
      true,
      true,
      true,
      false,
    ]);
    expect(messages[1].senderId).toBe("11");
    expect(messages[3].metadata?.parentChannelId).toBe("200");
    expect(messages[4].senderId).toBe("10");
  });

  it("Discord test_access_filter_threads_bots_webhooks_and_dedup applies guild and DM access before durable dedupe", async () => {
    const value = await discordFixture({
      fields: {
        allow_all_channels: false,
        allowed_channel_ids: ["200"],
        allowed_user_ids: ["10"],
      },
    });
    await value.start();
    value.dispatch([
      rawDiscord(),
      rawDiscord(),
      rawDiscord({ id: "2", channel_id: "201" }),
      rawDiscord({ id: "3", author: { id: "10", bot: true } }),
      rawDiscord({ id: "4", webhook_id: "123" }),
      rawDiscord({ id: "5", channel_id: "300", parent_id: "200" }),
      rawDiscord({ id: "6", guild_id: undefined, author: { id: "11" } }),
      rawDiscord({ id: "7", guild_id: undefined }),
    ]);
    await vi.waitFor(() => expect(value.received).toHaveLength(4));
    expect(value.received.map((message) => message.id)).toEqual([
      "1",
      "1",
      "5",
      "7",
    ]);
    const runtime = await runtimeFixture("discord");
    for (const message of value.received)
      await runtime.runtime.receive(runtime.account, message);
    await runtime.runtime.drain();
    expect(runtime.prompts).toEqual(["hello", "hello", "hello"]);
  });

  it("Discord test_default_all_channels_accepts_unlisted_rooms_and_threads_but_not_dms", async () => {
    const value = await discordFixture();
    await value.start();
    value.dispatch([
      rawDiscord({ channel_id: "201" }),
      rawDiscord({ id: "2", channel_id: "301", parent_id: "201" }),
      rawDiscord({ id: "3", channel_id: "401", guild_id: "101" }),
      rawDiscord({ id: "4", guild_id: undefined }),
      rawDiscord({ id: "5", author: { id: "10", bot: true } }),
    ]);
    await vi.waitFor(() => expect(value.received).toHaveLength(3));
    expect(value.received.map((message) => message.conversationId)).toEqual([
      "201",
      "301",
      "401",
    ]);
  });

  it("Discord test_restricted_empty_channels_deny_guild_messages_but_keep_dm_access", async () => {
    const value = await discordFixture({
      fields: {
        allow_all_channels: false,
        allowed_channel_ids: [],
        allowed_user_ids: ["10"],
      },
    });
    await value.start();
    value.dispatch([
      rawDiscord(),
      rawDiscord({ id: "2", channel_id: "300", parent_id: "200" }),
      rawDiscord({ id: "3", guild_id: undefined }),
    ]);
    await vi.waitFor(() => expect(value.received).toHaveLength(1));
    expect(value.received[0].id).toBe("3");
  });

  it.each([true, false])(
    "Discord group mention activation stays closed with group_context.enabled=%s",
    async (enabled) => {
      const value = await runtimeFixture("discord", {
        group_context: { enabled },
      });
      for (const [id, content] of [
        "background",
        "@everyone hello",
        "<@99> question",
      ].entries()) {
        const message = parseDiscordMessage(
          rawDiscord({
            id: String(id),
            content,
            mentions: id === 2 ? [{ id: "99" }] : [],
          }),
          "99",
        )!;
        await value.runtime.receive(value.account, message);
      }
      await value.runtime.drain();
      expect(value.prompts).toHaveLength(1);
      if (enabled) {
        expect(value.prompts[0]).toContain("User 10: background");
        expect(value.prompts[0]).toContain("User 10: @everyone hello");
        expect(value.prompts[0]).toMatch(/\n\nquestion$/);
      } else expect(value.prompts).toEqual(["question"]);
    },
  );

  it("Discord test_parse_attachments retains typed image and generic file metadata", () => {
    const message = parseDiscordMessage(
      rawDiscord({
        attachments: [
          {
            content_type: "image/png",
            filename: "a.png",
            url: "https://cdn.discordapp.com/a.png",
            size: 15,
          },
          {
            filename: "note.txt",
            url: "https://cdn.discordapp.com/note.txt",
            size: 10,
          },
        ],
      }),
      "99",
    )!;
    expect(message.attachments?.map(({ kind }) => kind)).toEqual([
      "image",
      "file",
    ]);
    expect(message.attachments?.[1].mimeType).toBe("text/plain");
  });

  it.each([
    ["plain", "x".repeat(5100), ""],
    ["emoji", "😀".repeat(2300), ""],
    [
      "backticks",
      "```python\n" + "print('hello')\n".repeat(500) + "```",
      "```",
    ],
    ["tildes", "Before\n~~~js\n" + "a".repeat(4800) + "\n~~~\nAfter", "~~~"],
  ])(
    "Discord test_long_output_preserves_text_and_balances_fences handles %s",
    async (_name, text, marker) => {
      const value = await discordFixture();
      await value.adapter.send(incoming(), { text, final: true });
      const chunks = value.sent.map((sent) => String(sent.body.content));
      expect(chunks.length).toBeGreaterThan(1);
      expect(
        chunks.every((chunk) => chunk.length > 0 && chunk.length <= 2000),
      ).toBe(true);
      if (marker) {
        expect(
          chunks.every((chunk) => chunk.split(marker).length % 2 === 1),
        ).toBe(true);
        const body = (value: string) =>
          value
            .split(/\r?\n/)
            .filter((line) => !line.startsWith(marker))
            .join("");
        expect(body(chunks.join("\n"))).toBe(body(text));
      } else expect(chunks.join("")).toBe(text);
    },
  );

  it("Discord test_send_uses_native_thread_after_restart_and_blocks_mentions without a client cache", async () => {
    const value = await discordFixture();
    await value.adapter.send(incoming({ conversationId: "300" }), {
      text: "@everyone " + "x".repeat(2200),
      final: true,
    });
    expect(value.sent).toHaveLength(2);
    for (const sent of value.sent) {
      expect(sent.path).toBe("/api/v10/channels/300/messages");
      expect(sent.body.allowed_mentions).toEqual({ parse: [] });
    }
  });

  it.each([
    ["inline", "```inline code```\n" + "x".repeat(4000)],
    ["long header", "```" + "language".repeat(500) + "\ncontent"],
    ["four backticks", "````python\n" + "print('```')\n".repeat(500) + "````"],
  ])(
    "Discord test_split_does_not_truncate_inline_code_or_long_headers handles %s",
    async (name, text) => {
      const value = await discordFixture();
      await value.adapter.send(incoming(), { text, final: true });
      const chunks = value.sent.map((sent) => String(sent.body.content));
      expect(chunks.every((chunk) => chunk.length <= 2000)).toBe(true);
      if (name === "four backticks") {
        expect(chunks.every((chunk) => chunk.split("````").length === 3)).toBe(
          true,
        );
        expect(
          chunks.reduce(
            (total, chunk) => total + chunk.split("print('```')").length - 1,
            0,
          ),
        ).toBe(500);
      } else expect(chunks.join("")).toBe(text);
    },
  );

  it("Discord test_media_inline_and_backend_upload_failure_is_visible preserves Yomni bytes and reports failed upload", async () => {
    const value = await discordFixture({ uploadFailure: true });
    await value.adapter.send(incoming(), {
      text: "",
      final: true,
      attachments: [
        {
          name: "image.png",
          kind: "image",
          mimeType: "image/png",
          data: new Uint8Array([1, 2, 3]),
        },
      ],
    });
    const form = value.sent[0].body as FormData;
    expect([
      ...new Uint8Array(await (form.get("files[0]") as Blob).arrayBuffer()),
    ]).toEqual([1, 2, 3]);
    expect(value.sent.at(-1)?.body.content).toBe("[Attachment upload failed]");
    expect(value.sent.at(-1)?.body.allowed_mentions).toEqual({ parse: [] });
    expect(JSON.stringify(value.sent.at(-1))).not.toContain(
      "private upload failure",
    );
  });

  it("Discord test_attachment_download_uses_proxy_and_size_limit rejects 26 MiB before dispatch", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const value = await discordFixture({
      fileBytes: new Uint8Array(26 * 1024 * 1024),
    });
    await value.start();
    value.dispatch([
      rawDiscord({
        attachments: [
          {
            filename: "huge.png",
            content_type: "image/png",
            url: "https://cdn.discordapp.com/file",
            size: 26 * 1024 * 1024,
          },
        ],
      }),
    ]);
    await vi.waitFor(() =>
      expect(value.host.status).toHaveBeenCalledWith(
        "error",
        expect.any(String),
      ),
    );
    expect(value.host.receive).not.toHaveBeenCalled();
  });

  it("Discord restricted parent threads resolve native channel metadata and never admit ordinary siblings", async () => {
    const value = await discordFixture({
      fields: {
        allow_all_channels: false,
        allowed_channel_ids: ["200"],
        allowed_user_ids: ["10"],
      },
      channelInfo: {
        "300": { type: 11, parent_id: "200" },
        "301": { type: 0, parent_id: "200" },
      },
    });
    await value.start();
    value.dispatch([
      rawDiscord({ id: "thread", channel_id: "300" }),
      rawDiscord({ id: "ordinary", channel_id: "301" }),
      rawDiscord({ id: "barrier", guild_id: undefined }),
    ]);
    await vi.waitFor(() =>
      expect(value.received.some((message) => message.id === "thread")).toBe(
        true,
      ),
    );
    expect(value.received.some((message) => message.id === "ordinary")).toBe(
      false,
    );
    expect(
      value.received.find((message) => message.id === "thread")?.metadata
        ?.parentChannelId,
    ).toBe("200");
    value.dispatch([rawDiscord({ id: "second-thread", channel_id: "300" })]);
    await vi.waitFor(() =>
      expect(
        value.received.some((message) => message.id === "second-thread"),
      ).toBe(true),
    );
    expect(
      value.fetch.mock.calls.filter(([url]) =>
        String(url).endsWith("/channels/300"),
      ),
    ).toHaveLength(1);
  });

  it("Discord validation failure during start never includes an underlying credential-bearing error", async () => {
    const value = await discordFixture();
    value.fetch.mockRejectedValue(
      new Error("fake-token proxy-user:proxy-password"),
    );
    const error = await value.adapter.start().catch((error: unknown) => error);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).not.toContain("fake-token");
    expect(String(error)).not.toContain("proxy-password");
  });

  it.each([
    ["code", "`<x>&`", "<code>&lt;x&gt;&amp;</code>"],
    [
      "fenced code",
      "```ts\nlet x = 1 < 2;\n```",
      '<pre><code class="language-ts">let x = 1 &lt; 2;\n</code></pre>',
    ],
    [
      "emphasis",
      "***both*** **bold** __strong__ *italic* _em_ ~~gone~~ ||hidden||",
      "<b><i>both</i></b> <b>bold</b> <b>strong</b> <i>italic</i> <i>em</i> <s>gone</s> <tg-spoiler>hidden</tg-spoiler>",
    ],
    [
      "blocks",
      "# Heading\n- item\n---\n> quote\n>\n> tail",
      "<b>Heading</b>\n• item\n———\n<blockquote>quote\n\ntail</blockquote>",
    ],
    [
      "links",
      '[safe](https://example.test/a?x=1&y="2")',
      '<a href="https://example.test/a?x=1&amp;y=&quot;2&quot;">safe</a>',
    ],
    ["literal HTML", "raw <b>&", "raw &lt;b&gt;&amp;"],
    [
      "literal code emphasis",
      "```\n**literal**\n```",
      "<pre>**literal**\n</pre>",
    ],
  ])(
    "Telegram reference markdown HTML supports %s without exposing raw markup",
    async (_name, text, html) => {
      const bodies: Record<string, any>[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url, init: RequestInit) => {
          bodies.push(JSON.parse(String(init.body)));
          return response({ ok: true, result: { message_id: 1 } });
        }),
      );
      const adapter = createTelegramAdapter(account("telegram"), {
        signal: new AbortController().signal,
        receive: async () => {},
        status: () => {},
      });
      cleanups.push(() => adapter.stop());
      await adapter.send(incoming(), { text, final: true });
      expect(bodies[0]).toMatchObject({ text: html, parse_mode: "HTML" });
    },
  );

  it.each([
    ["image", "sendPhoto"],
    ["audio", "sendAudio"],
    ["video", "sendVideo"],
    ["file", "sendDocument"],
  ] as const)(
    "Telegram reference media sends %s bytes to %s with forum routing",
    async (kind, method) => {
      const uploads: { url: string; body: FormData }[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url, init: RequestInit) => {
          uploads.push({ url: String(url), body: init.body as FormData });
          return response({ ok: true, result: { message_id: 1 } });
        }),
      );
      const adapter = createTelegramAdapter(account("telegram"), {
        signal: new AbortController().signal,
        receive: async () => {},
        status: () => {},
      });
      cleanups.push(() => adapter.stop());
      await adapter.send(incoming({ threadId: "77" }), {
        text: "",
        final: true,
        attachments: [
          { kind, name: "media.bin", data: new Uint8Array([1, 2]) },
        ],
      });
      expect(uploads[0].url).toMatch(new RegExp(`/${method}$`));
      expect(uploads[0].body.get("message_thread_id")).toBe("77");
      const file = uploads[0].body.get(method.slice(4).toLowerCase()) as File;
      expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([1, 2]);
    },
  );

  it("Telegram rejects an inline upload above its 50 MB platform budget", async () => {
    const fetch = vi.fn(async () =>
      response({ ok: true, result: { message_id: 1 } }),
    );
    vi.stubGlobal("fetch", fetch);
    const adapter = createTelegramAdapter(account("telegram"), {
      signal: new AbortController().signal,
      receive: async () => {},
      status: () => {},
    });
    cleanups.push(() => adapter.stop());
    await expect(
      adapter.send(incoming(), {
        text: "",
        final: true,
        attachments: [
          { name: "oversize.bin", data: new Uint8Array(50 * 1024 * 1024 + 1) },
        ],
      }),
    ).rejects.toThrow("50 MB");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("Discord streams bytes under the 25 MiB budget even when attachment size is missing", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const value = await discordFixture({
      fileBytes: new Uint8Array(26 * 1024 * 1024),
    });
    await value.start();
    value.dispatch([
      rawDiscord({
        attachments: [
          { filename: "huge.png", url: "https://cdn.discordapp.com/file" },
        ],
      }),
    ]);
    await vi.waitFor(() =>
      expect(value.host.status).toHaveBeenCalledWith(
        "error",
        expect.any(String),
      ),
    );
    expect(value.host.receive).not.toHaveBeenCalled();
  });

  it("Discord normalizes protocol-relative media URLs before fetching bytes", async () => {
    const value = await discordFixture();
    await value.start();
    value.dispatch([
      rawDiscord({
        attachments: [
          { filename: "image.png", url: "//cdn.discordapp.com/file" },
        ],
      }),
    ]);
    await vi.waitFor(() => expect(value.received).toHaveLength(1));
    expect(
      value.fetch.mock.calls.some(
        ([url]) => String(url) === "https://cdn.discordapp.com/file",
      ),
    ).toBe(true);
    expect(value.received[0].attachments?.[0].data).toEqual(
      new Uint8Array([1, 2]),
    );
  });

  it("Discord removes obsolete streamed chunks when the final reply shrinks", async () => {
    const value = await discordFixture();
    await value.adapter.send(incoming(), {
      text: "x".repeat(5100),
      key: "run",
      final: false,
    });
    await value.adapter.send(incoming(), {
      text: "short",
      key: "run",
      final: true,
    });
    expect(value.sent.filter((sent) => sent.method === "PATCH")).toHaveLength(
      1,
    );
    expect(
      value.sent
        .filter((sent) => sent.method === "DELETE")
        .map((sent) => sent.path),
    ).toEqual([
      "/api/v10/channels/200/messages/sent-2",
      "/api/v10/channels/200/messages/sent-3",
    ]);
  });

  it.each(["telegram", "discord"] as const)(
    "%s outbound URL media downloads use the account proxy rather than host fetch",
    async (kind) => {
      const tunnels: string[] = [];
      const server = createServer();
      server.on("connect", (request, socket) => {
        tunnels.push(request.url || "");
        socket.end(
          "HTTP/1.1 502 Fixture Complete\r\nConnection: close\r\n\r\n",
        );
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      cleanups.push(
        () => new Promise<void>((resolve) => server.close(() => resolve())),
      );
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Missing proxy port");
      const fetch = vi.fn(async () => response({}, 401));
      vi.stubGlobal("fetch", fetch);
      const adapter = (
        kind === "telegram" ? createTelegramAdapter : createDiscordAdapter
      )(account(kind, { http_proxy: `http://127.0.0.1:${address.port}` }), {
        signal: new AbortController().signal,
        receive: async () => {},
        status: () => {},
      });
      cleanups.push(() => adapter.stop());
      await adapter
        .send(incoming(), {
          text: "",
          final: true,
          attachments: [
            { name: "file.bin", url: "https://media.invalid/file" },
          ],
        })
        .catch(() => {});
      expect(fetch).not.toHaveBeenCalled();
      expect(tunnels).toContain("media.invalid:443");
    },
  );

  it("Discord reference proxy auth preserves password separators in the actual CONNECT header", async () => {
    let authorization: string | undefined;
    const server = createServer();
    server.on("connect", (request, socket) => {
      authorization = request.headers["proxy-authorization"];
      socket.end("HTTP/1.1 502 Fixture Complete\r\nConnection: close\r\n\r\n");
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    cleanups.push(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
    );
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing proxy port");
    const adapter = createDiscordAdapter(
      account("discord", {
        http_proxy: `http://127.0.0.1:${address.port}`,
        http_proxy_auth: "alice:pass:word",
      }),
      {
        signal: new AbortController().signal,
        receive: async () => {},
        status: () => {},
      },
    );
    cleanups.push(() => adapter.stop());
    await expect(adapter.probe()).rejects.toThrow();
    expect(authorization).toBe(
      `Basic ${Buffer.from("alice:pass:word").toString("base64")}`,
    );
  });

  it.each([
    ["image", "image.png", "image/png"],
    ["file", "document.txt", "text/plain"],
  ] as const)(
    "Discord reference media uploads successful native %s bytes",
    async (kind, name, mimeType) => {
      const value = await discordFixture();
      await value.adapter.send(incoming(), {
        text: "",
        final: true,
        attachments: [
          { kind, name, mimeType, data: new Uint8Array([1, 2, 3]) },
        ],
      });
      expect(value.sent).toHaveLength(1);
      const form = value.sent[0].body as FormData;
      const file = form.get("files[0]") as File;
      expect(file.name).toBe(name);
      expect(file.type).toBe(mimeType);
      expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([1, 2, 3]);
      expect(
        JSON.parse(String(form.get("payload_json"))).allowed_mentions,
      ).toEqual({ parse: [] });
    },
  );

  it.each(["telegram", "discord"] as const)(
    "%s reference typing targets the native channel and topic",
    async (kind) => {
      const calls: { url: string; init: RequestInit }[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url, init: RequestInit) => {
          calls.push({ url: String(url), init });
          return response(
            kind === "telegram" ? { ok: true, result: true } : {},
          );
        }),
      );
      const adapter = (
        kind === "telegram" ? createTelegramAdapter : createDiscordAdapter
      )(account(kind), {
        signal: new AbortController().signal,
        receive: async () => {},
        status: () => {},
      });
      cleanups.push(() => adapter.stop());
      expect(adapter.typing).toBeTypeOf("function");
      await adapter.typing!(incoming({ threadId: "77" }));
      if (kind === "telegram") {
        expect(calls[0].url).toMatch(/\/sendChatAction$/);
        expect(JSON.parse(String(calls[0].init.body))).toMatchObject({
          chat_id: "200",
          message_thread_id: 77,
          action: "typing",
        });
      } else {
        expect(calls[0].url).toMatch(/\/channels\/200\/typing$/);
        expect(calls[0].init.method).toBe("POST");
      }
    },
  );

  it("Telegram show_typing false avoids the chat action request", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const adapter = createTelegramAdapter(
      account("telegram", { show_typing: false }),
      {
        signal: new AbortController().signal,
        receive: async () => {},
        status: () => {},
      },
    );
    cleanups.push(() => adapter.stop());
    expect(adapter.typing).toBeTypeOf("function");
    await adapter.typing!(incoming());
    expect(fetch).not.toHaveBeenCalled();
  });

  it("Discord READY state transitions through disconnect and authenticated RESUMED", async () => {
    const value = await discordFixture();
    await value.start();
    [...value.server.clients][0].close(4000, "fixture reconnect");
    await vi.waitFor(() =>
      expect(value.host.status).toHaveBeenCalledWith("connecting"),
    );
    await vi.waitFor(
      () =>
        expect(
          value.host.status.mock.calls.filter(
            ([state]) => state === "connected",
          ),
        ).toHaveLength(2),
      { timeout: 4000 },
    );
    expect(value.resumes).toEqual([
      { token: "fake-token", session_id: "session", seq: 1 },
    ]);
    expect(value.identifies).toHaveLength(1);
  });

  it.each(["network", "unauthorized"])(
    "Telegram does not duplicate a %s failure by retrying it as plain text",
    async (mode) => {
      const fetch = vi.fn(async () => {
        if (mode === "network") throw new Error("fixture network failure");
        return response({ ok: false, error_code: 401 });
      });
      vi.stubGlobal("fetch", fetch);
      const adapter = createTelegramAdapter(account("telegram"), {
        signal: new AbortController().signal,
        receive: async () => {},
        status: () => {},
      });
      cleanups.push(() => adapter.stop());
      await expect(
        adapter.send(incoming(), { text: "hello", final: true }),
      ).rejects.toThrow();
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it("Discord reference token alias trims credentials when authenticating native REST", async () => {
    const value = await discordFixture({
      fields: { bot_token: undefined, token: " t " },
    });
    await value.adapter.probe();
    const credentials = value.fetch.mock.calls
      .filter(([url]) => String(url).endsWith("/users/@me"))
      .map(
        ([, init]) => (init.headers as Record<string, string>).Authorization,
      );
    expect(credentials).toEqual(["Bot t"]);
    expect(value.identifies[0].token).toBe("t");
    await vi.waitFor(() => expect(value.server.clients.size).toBe(0));
  });
});
