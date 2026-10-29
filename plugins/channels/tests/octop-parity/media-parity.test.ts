// Business vectors adapted from MIT Octop gateway 1.0.0, Copyright (c) 2026 Octop.
// Reference IDs are kept in test titles and media-mapping.json for auditability.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as qq from "../../src/adapters/qq";
import {
  createWeixinAdapter,
  encryptWeixinMedia,
} from "../../src/adapters/weixin";
import { parseXiaoyiMessage } from "../../src/adapters/xiaoyi";
import {
  createYuanbaoAdapter,
  parseYuanbaoMessage,
  yuanbaoResourceId,
} from "../../src/adapters/yuanbao";
import * as yuanbaoWire from "../../src/adapters/yuanbao-protocol";
import {
  QqStreamSession,
  nextStreamSequence,
} from "../../src/adapters/qq-stream";
import { once } from "node:events";
import { WebSocketServer } from "ws";
import { createCipheriv, randomBytes } from "node:crypto";
import { constraintsFor } from "../../src/channel-constraints";
import type {
  ChannelAccount,
  ChannelAdapterHost,
  ChannelMessage,
} from "../../src/types";

const makeAccount = (
  kind: ChannelAccount["kind"],
  fields: Record<string, unknown> = {},
): ChannelAccount => ({
  id: "parity",
  name: kind,
  kind,
  enabled: true,
  projectId: "project",
  selection: {
    profileId: "profile",
    model: "model",
    reasoningEffort: "medium",
  },
  fields,
  responseMode: "stream",
  showThinking: false,
  showToolHints: false,
});
const makeHost = (): ChannelAdapterHost => ({
  signal: new AbortController().signal,
  receive: vi.fn(async () => {}),
  status: vi.fn(),
});
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
const message = (kind = "c2c"): ChannelMessage => ({
  id: "inbound",
  conversationId: `${kind}:user`,
  senderId: "user",
  text: "hello",
  group: kind === "group",
  mentioned: true,
  metadata: { kind, destination: "user" },
});
const resources: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of resources.splice(0).reverse()) await cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("Octop media parity", () => {
  it("QQ AT event strips a leading bot user mention distinct from its application ID", () => {
    const parsed = qq.parseQqMessage(
      "GROUP_AT_MESSAGE_CREATE",
      {
        id: "m",
        author: { member_openid: "u" },
        group_openid: "g",
        content: "<@!99999> hi group <@other>",
      },
      "application-id",
    )!;
    expect(parsed.text).toBe("hi group <@other>");
  });
  it("QQ TestQQChannelUnit.test_parse_inbound_classifies_qq_voice_without_asr_as_audio", () => {
    const result = qq.parseQqMessage(
      "C2C_MESSAGE_CREATE",
      {
        id: "m",
        author: { user_openid: "u" },
        attachments: [{ content_type: "voice", url: "//cdn.test/voice.silk" }],
      },
      "bot",
    )!;
    expect(result.attachments).toEqual([
      expect.objectContaining({
        kind: "audio",
        url: "https://cdn.test/voice.silk",
        mimeType: undefined,
      }),
    ]);
  });
  it("QQ TestQQChannelUnit.test_group_bot_mention_is_removed_and_generic_file_mime_is_deferred", () => {
    const result = qq.parseQqMessage(
      "GROUP_MESSAGE_CREATE",
      {
        id: "m",
        author: { member_openid: "u" },
        group_openid: "g",
        content: "read<@opaque> <@other>",
        mentions: [{ id: "opaque", is_you: true }],
        attachments: [
          { url: "//cdn.test/a.pdf", content_type: "file", filename: "a.pdf" },
        ],
      },
      "app-id",
    )!;
    expect(result.text).toBe("read <@other>");
    expect(result.mentioned).toBe(true);
    expect(result.attachments?.[0]).toMatchObject({
      name: "a.pdf",
      kind: "file",
      mimeType: undefined,
    });
  });
  it("QQ TestQQChannelUnit.test_parse_inbound_with_quoted_pdf_attachment", () => {
    const result = qq.parseQqMessage(
      "GROUP_AT_MESSAGE_CREATE",
      {
        id: "m",
        author: { member_openid: "u" },
        group_openid: "g",
        content: "summarize",
        message_scene: { ext: ["msg_idx=current", "ref_msg_idx=previous"] },
        msg_elements: [
          { msg_idx: "current", content: "summarize" },
          {
            msg_idx: "previous",
            content: "quarterly report",
            attachments: [
              {
                url: "//cdn.test/report.pdf",
                content_type: "application/pdf",
                filename: "report.pdf",
              },
            ],
          },
        ],
      },
      "bot",
    )!;
    expect(result.text).toContain("[quoted message: quarterly report]");
    expect(result.attachments?.[0]).toMatchObject({
      name: "report.pdf",
      mimeType: "application/pdf",
      url: "https://cdn.test/report.pdf",
    });
  });
  it("QQ TestQQChannelUnit.test_parse_inbound_with_platform_recent_group_context", () => {
    const result = qq.parseQqMessage(
      "GROUP_AT_MESSAGE_CREATE",
      {
        id: "m",
        author: { member_openid: "bob" },
        group_openid: "g",
        content: "what?",
        message_scene: { ext: ["msg_idx=current"] },
        msg_elements: [
          {
            msg_idx: "previous",
            content: "quarterly report",
            author: { member_openid: "alice", username: "Alice" },
            attachments: [
              {
                url: "https://cdn.test/report.pdf",
                content_type: "application/pdf",
                filename: "report.pdf",
              },
            ],
          },
          { msg_idx: "current", content: "what?" },
        ],
      },
      "bot",
    )!;
    expect(result.metadata?.group_context).toEqual([
      expect.objectContaining({
        senderId: "alice",
        senderName: "Alice",
        text: "quarterly report",
        attachments: [expect.objectContaining({ name: "report.pdf" })],
      }),
    ]);
  });
  it.each([
    ["C2C_MESSAGE_CREATE", "c2c:user", false, true],
    ["GROUP_AT_MESSAGE_CREATE", "group:g", true, true],
    ["GROUP_MESSAGE_CREATE", "group:g", true, false],
    ["DIRECT_MESSAGE_CREATE", "direct:guild", false, true],
    ["AT_MESSAGE_CREATE", "channel:channel", true, true],
  ])(
    "QQ inbound identity text ASR and attachment routing %s",
    (type, destination, group, mentioned) => {
      const parsed = qq.parseQqMessage(
        type as string,
        {
          id: "m",
          author: {
            id: "user",
            user_openid: "user",
            member_openid: "user",
            username: "Alice",
          },
          group_openid: "g",
          guild_id: "guild",
          channel_id: "channel",
          content: "hello world",
          attachments: [
            {
              content_type: "voice",
              asr_refer_text: "voice transcript",
              url: "https://cdn.test/audio",
            },
            { content_type: "image/jpeg", url: "//cdn.test/photo.jpg" },
            {
              content_type: "application/pdf",
              url: "cdn.test/doc.pdf",
              filename: "doc.pdf",
            },
          ],
        },
        "bot",
      )!;
      expect(parsed).toMatchObject({
        senderId: "user",
        senderName: "Alice",
        conversationId: destination,
        group,
        mentioned,
        text: "hello world\nvoice transcript",
      });
      expect(parsed.attachments?.map((item) => item.kind)).toEqual([
        "image",
        "file",
      ]);
      expect(parsed.attachments?.[1]).toMatchObject({
        name: "doc.pdf",
        url: "https://cdn.test/doc.pdf",
        mimeType: "application/pdf",
      });
    },
  );
  it.each([400, 200])(
    "QQ stream failure %s falls back to a completed static answer",
    async (status) => {
      const calls: Array<{ url: string; body: Record<string, any> }> = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body || "{}"));
          calls.push({ url, body });
          if (url.includes("getAppAccessToken"))
            return json({ access_token: "access", expires_in: 7200 });
          if (url.endsWith("stream_messages"))
            return json({ code: 40007 }, status);
          return json({ id: "sent" });
        }),
      );
      const adapter = qq.createQqAdapter(
        makeAccount("qq", { app_id: "app", secret: "secret" }),
        makeHost(),
      );
      resources.push(() => adapter.stop());
      await adapter.send(message(), { text: "Hello", final: false });
      await adapter.send(message(), { text: "Hello", final: true });
      expect(
        calls
          .filter((call) => call.url.endsWith("/messages"))
          .map((call) => call.body.markdown?.content || call.body.content),
      ).toEqual(["Hello"]);
    },
  );
  it("QQ TestQQChannelStream.test_think_tags_stay_out_of_streamed_answer", async () => {
    const posts: Record<string, any>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes("getAppAccessToken"))
          return json({ access_token: "a" });
        posts.push(JSON.parse(String(init?.body)));
        return json({ id: "stream" });
      }),
    );
    const adapter = qq.createQqAdapter(
      makeAccount("qq", { app_id: "app", secret: "secret" }),
      makeHost(),
    );
    resources.push(() => adapter.stop());
    await adapter.send(message(), {
      text: "<think>private reasoning</think>Answer",
      final: true,
    });
    expect(posts.at(-1)?.content_raw.trim()).toBe("Answer");
    expect(JSON.stringify(posts)).not.toContain("private reasoning");
  });
  it.each(["c2c", "group", "channel", "direct"])(
    "QQ static Markdown routing and fallback %s",
    async (kind) => {
      const calls: any[] = [];
      let failMarkdown = true;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init?: RequestInit) => {
          if (url.includes("getAppAccessToken"))
            return json({ access_token: "access" });
          const body = JSON.parse(String(init?.body));
          calls.push({ url, body });
          if (body.msg_type === 2 && failMarkdown) {
            failMarkdown = false;
            return json({}, 400);
          }
          return json({ id: "sent" });
        }),
      );
      const adapter = qq.createQqAdapter(
        {
          ...makeAccount("qq", { app_id: "app", secret: "secret" }),
          responseMode: "invoke",
        },
        makeHost(),
      );
      resources.push(() => adapter.stop());
      await adapter.send(message(kind), {
        text: "hello **markdown**",
        final: false,
      });
      expect(calls).toHaveLength(0);
      await adapter.send(message(kind), {
        text: "hello **markdown**",
        final: true,
      });
      await adapter.send(message(kind), { text: "again", final: true });
      const path =
        kind === "c2c"
          ? "/v2/users/user/messages"
          : kind === "group"
            ? "/v2/groups/user/messages"
            : kind === "direct"
              ? "/dms/user/messages"
              : "/channels/user/messages";
      expect(calls.every((call) => call.url.endsWith(path))).toBe(true);
      expect(calls.at(-1).body.content).toBe("again");
      if (["c2c", "group"].includes(kind))
        expect(calls.map((call) => call.body.msg_type)).toEqual([2, 0, 0]);
      expect(calls.at(-1).body.msg_seq).toBe(2);
    },
  );
  it.each(["c2c", "group"])(
    "QQ TestQQMsgSeq.test_send_message_proactive_no_seq %s",
    async (kind) => {
      const calls: any[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url, init) => {
          if (String(url).includes("getAppAccessToken"))
            return json({ access_token: "a" });
          calls.push({ url, body: JSON.parse(init.body) });
          return json({ id: "sent" });
        }),
      );
      const adapter = qq.createQqAdapter(
        {
          ...makeAccount("qq", { app_id: "a", secret: "s" }),
          responseMode: "invoke",
        },
        makeHost(),
      );
      resources.push(() => adapter.stop());
      await adapter.send(
        {
          ...message(kind),
          id: "",
          metadata: {
            msg_type: kind,
            [kind === "group" ? "group_openid" : "user_openid"]: "destination",
          },
        },
        { text: "proactive hello", final: true },
      );
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toContain(
        kind === "group" ? "/v2/groups/destination" : "/v2/users/destination",
      );
      expect(calls[0].body).toEqual({
        msg_type: 2,
        content: "",
        markdown: { content: "proactive hello" },
      });
    },
  );
  it("QQ sparse proactive metadata defaults to a C2C conversation destination", async () => {
    const posts: any[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        if (String(url).includes("getAppAccessToken"))
          return json({ access_token: "a" });
        posts.push({ url, body: JSON.parse(init.body) });
        return json({ id: "sent" });
      }),
    );
    const adapter = qq.createQqAdapter(
      {
        ...makeAccount("qq", { app_id: "a", secret: "s" }),
        responseMode: "invoke",
      },
      makeHost(),
    );
    resources.push(() => adapter.stop());
    await adapter.send(
      { ...message(), id: "", conversationId: "destination", metadata: {} },
      { text: "scheduled message", final: true },
    );
    expect(posts[0].url).toContain("/v2/users/destination/messages");
    expect(posts[0].body.markdown.content).toBe("scheduled message");
    expect(posts[0].body).not.toHaveProperty("msg_id");
  });
  it("QQ static reply counters are independent and bounded after eviction", async () => {
    const sent: any[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        if (String(url).includes("getAppAccessToken"))
          return json({ access_token: "a" });
        sent.push(JSON.parse(init.body));
        return json({ id: "sent" });
      }),
    );
    const adapter = qq.createQqAdapter(
      {
        ...makeAccount("qq", { app_id: "a", secret: "s" }),
        responseMode: "invoke",
      },
      makeHost(),
    );
    resources.push(() => adapter.stop());
    for (let i = 0; i < 1100; i++)
      await adapter.send(
        { ...message("group"), id: `m${i}` },
        { text: "hi", final: true },
      );
    await adapter.send(
      { ...message("group"), id: "m1099" },
      { text: "twice", final: true },
    );
    await adapter.send(
      { ...message("group"), id: "m0" },
      { text: "evicted", final: true },
    );
    expect(sent.slice(-2).map((body) => body.msg_seq)).toEqual([2, 1]);
    expect(sent[0].msg_seq).toBe(1);
  });
  it("QQ refreshes access on 401 and before short hard expiry", async () => {
    vi.useFakeTimers();
    let signs = 0,
      sends = 0;
    const headers: any[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        if (String(url).includes("getAppAccessToken"))
          return json({ access_token: `token${++signs}`, expires_in: 61 });
        headers.push(init.headers);
        return ++sends === 1 ? json({}, 401) : json({ id: "sent" });
      }),
    );
    const adapter = qq.createQqAdapter(
      {
        ...makeAccount("qq", { app_id: "a", secret: "s" }),
        responseMode: "invoke",
      },
      makeHost(),
    );
    resources.push(() => adapter.stop());
    await adapter.send(message("group"), { text: "hello", final: true });
    expect(signs).toBe(2);
    expect(headers.map((value) => value.Authorization)).toEqual([
      "QQBot token1",
      "QQBot token2",
    ]);
    await vi.advanceTimersByTimeAsync(1000);
    await adapter.send(message("group"), { text: "again", final: true });
    expect(signs).toBe(3);
  });
  it("QQ real gateway HELLO READY resume invalid-session and start-stop preserve authentication", async () => {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(server, "listening");
    resources.push(async () => {
      for (const client of server.clients) client.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const url = `ws://127.0.0.1:${(server.address() as { port: number }).port}`;
    const frames: any[] = [];
    let signs = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) =>
        input.includes("getAppAccessToken")
          ? json({ access_token: `access${++signs}` })
          : json({ url }),
      ),
    );
    let connections = 0;
    server.on("connection", (socket) => {
      const index = ++connections;
      socket.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 30000 } }));
      socket.on("message", (raw) => {
        const payload = JSON.parse(raw.toString());
        frames.push(payload);
        if (payload.op === 2) {
          socket.send(
            JSON.stringify({
              op: 0,
              t: "READY",
              s: 7,
              d: { session_id: "session" },
            }),
          );
          if (index === 1) socket.send(JSON.stringify({ op: 7 }));
        }
        if (payload.op === 6) {
          socket.send(JSON.stringify({ op: 0, t: "RESUMED", s: 8, d: {} }));
          if (index === 2) socket.send(JSON.stringify({ op: 9, d: true }));
          else if (index === 3)
            socket.send(JSON.stringify({ op: 9, d: false }));
        }
      });
    });
    const host = makeHost();
    const adapter = qq.createQqAdapter(
      makeAccount("qq", { app_id: "app", secret: "secret" }),
      host,
    );
    resources.push(() => adapter.stop());
    await adapter.start();
    await vi.waitFor(
      () => expect(frames.filter((frame) => frame.op === 2)).toHaveLength(2),
      { timeout: 10000, interval: 20 },
    );
    const resumes = frames.filter((frame) => frame.op === 6);
    expect(resumes).toHaveLength(2);
    expect(resumes[0].d).toMatchObject({ session_id: "session", seq: 7 });
    expect(resumes[1].d.seq).toBe(8);
    expect(
      frames.every((frame) =>
        String(frame.d?.token).startsWith("QQBot access"),
      ),
    ).toBe(true);
    expect(signs).toBeGreaterThanOrEqual(4);
    expect(host.status).toHaveBeenCalledWith("connected");
    await adapter.stop();
  });
  it("QQ TestQQChannelStream.test_incomplete_table_is_not_streamed_until_first_row", async () => {
    const posts: any[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        if (String(url).includes("getAppAccessToken"))
          return json({ access_token: "a" });
        posts.push(JSON.parse(init.body));
        return json({ id: "sid" });
      }),
    );
    const adapter = qq.createQqAdapter(
      makeAccount("qq", { app_id: "a", secret: "s", stream_throttle_ms: 0 }),
      makeHost(),
    );
    resources.push(() => adapter.stop());
    for (const text of [
      "## 五\n\n",
      "## 五\n\n| 能力 | 说明 |\n",
      "## 五\n\n| 能力 | 说明 |\n| --- | --- |\n",
      "## 五\n\n| 能力 | 说明 |\n| --- | --- |\n| 路由 | 分派 |\n| 问答还在写",
    ]) {
      await adapter.send(message(), { text, final: false });
      await new Promise((resolve) => setImmediate(resolve));
    }
    await adapter.send(message(), {
      text: "## 五\n\n| 能力 | 说明 |\n| --- | --- |\n| 路由 | 分派 |\n| 问答还在写",
      final: true,
    });
    expect(
      posts
        .filter((post) => post.input_state === 1)
        .every(
          (post) =>
            !post.content_raw.includes("| 能力 |") ||
            post.content_raw.includes("| 路由 |"),
        ),
    ).toBe(true);
    expect(posts.at(-1).content_raw).toContain("| 问答还在写");
  });
  it("QQ hold starts model input before HTTP returns and refreshes the hold until completion", async () => {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(server, "listening");
    resources.push(async () => {
      for (const client of server.clients) client.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const url = `ws://127.0.0.1:${(server.address() as { port: number }).port}`;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const posts: any[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input, init) => {
        if (String(input).includes("getAppAccessToken"))
          return json({ access_token: "a" });
        if (String(input).endsWith("gateway/bot")) return json({ url });
        const body = JSON.parse(init.body);
        posts.push(body);
        if (posts.length === 1) await gate;
        return json({ id: "sid" });
      }),
    );
    server.on("connection", (socket) => {
      socket.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 30000 } }));
      socket.on("message", (raw) => {
        if (JSON.parse(raw.toString()).op !== 2) return;
        socket.send(
          JSON.stringify({ op: 0, t: "READY", s: 1, d: { session_id: "s" } }),
        );
        socket.send(
          JSON.stringify({
            op: 0,
            t: "C2C_MESSAGE_CREATE",
            s: 2,
            d: {
              id: "hold",
              author: { user_openid: "u" },
              content: "question",
            },
          }),
        );
      });
    });
    const host = makeHost();
    const adapter = qq.createQqAdapter(
      makeAccount("qq", {
        app_id: "a",
        secret: "s",
        stream_throttle_ms: 0,
        stream_hold_keepalive_s: 0.01,
      }),
      host,
    );
    vi.mocked(host.receive).mockImplementation(async (message) => {
      await adapter.beginReply?.(message);
    });
    resources.push(() => adapter.stop());
    await adapter.start();
    await vi.waitFor(() => expect(host.receive).toHaveBeenCalledTimes(1));
    expect(posts[0].content_raw).toBe("\n");
    release();
    await new Promise((resolve) => setTimeout(resolve, 35));
    const incoming = vi.mocked(host.receive).mock.calls[0][0];
    await adapter.send(incoming, { text: "Answer", final: true });
    expect(
      posts.filter(
        (post) => post.input_state === 1 && post.content_raw === "\n",
      ).length,
    ).toBeGreaterThanOrEqual(2);
    expect(posts.at(-1)).toMatchObject({
      input_state: 10,
      content_raw: "\nAnswer\n",
    });
  });
  it("QQ hold-only stream failure still delivers static completion and media after DONE", async () => {
    const posts: any[] = [];
    let streamFrames = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        if (String(url).includes("getAppAccessToken"))
          return json({ access_token: "a" });
        const body = JSON.parse(init.body);
        posts.push({ url, body });
        if (String(url).endsWith("stream_messages"))
          return ++streamFrames === 1
            ? json({ id: "sid" })
            : json({ code: 40007 });
        return json({ file_info: "info", id: "sent" });
      }),
    );
    const adapter = qq.createQqAdapter(
      makeAccount("qq", { app_id: "a", secret: "s", stream_throttle_ms: 0 }),
      makeHost(),
    );
    resources.push(() => adapter.stop());
    await adapter.send(message(), { text: "", final: false });
    await new Promise((resolve) => setImmediate(resolve));
    await adapter.send(message(), {
      text: "see file",
      final: true,
      attachments: [{ name: "a.pdf", kind: "file", data: Buffer.from("PDF") }],
    });
    const staticAnswer = posts.find(
      (post) => post.body.markdown?.content === "see file",
    );
    expect(staticAnswer).toBeDefined();
    const done = posts.findIndex((post) => post.body.input_state === 10);
    const media = posts.findIndex((post) =>
      String(post.url).endsWith("/files"),
    );
    expect(done).toBeGreaterThanOrEqual(0);
    expect(media).toBeGreaterThan(done);
    expect(posts.at(-1).body).toMatchObject({
      msg_type: 7,
      media: { file_info: "info" },
    });
  });
  it("QQ native tool reset discards pre-tool narration and keeps stream identity for the authoritative answer", async () => {
    const posts: any[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        if (String(url).includes("getAppAccessToken"))
          return json({ access_token: "a" });
        posts.push(JSON.parse(init.body));
        return json({ id: "same-stream" });
      }),
    );
    const adapter = qq.createQqAdapter(
      makeAccount("qq", { app_id: "a", secret: "s", stream_throttle_ms: 0 }),
      makeHost(),
    );
    resources.push(() => adapter.stop());
    await adapter.beginReply?.(message());
    await adapter.send(message(), {
      key: "run",
      text: "Let me search. ",
      final: false,
    });
    await new Promise((resolve) => setImmediate(resolve));
    await adapter.send(message(), {
      key: "run",
      text: "",
      final: false,
      reset: true,
    });
    await adapter.send(message(), {
      key: "run",
      text: "下面是新闻",
      final: true,
      reset: true,
    });
    expect(JSON.stringify(posts)).not.toContain("Let me search");
    expect(posts.at(-1)).toMatchObject({
      content_raw: "\n下面是新闻\n",
      stream_msg_id: "same-stream",
      input_state: 10,
    });
    expect(new Set(posts.map((post) => post.msg_seq)).size).toBe(1);
    expect(posts.map((post) => post.index)).toEqual(
      posts.map((_post, index) => index),
    );
    // A complete pre-tool block can already have reached QQ. The explicit
    // native reset must also replace that accepted prefix instead of appending.
    await adapter.beginReply?.({ ...message(), id: "next" });
    await adapter.send(
      { ...message(), id: "next" },
      { text: "Old narration.\n\n", final: false },
    );
    await new Promise((resolve) => setImmediate(resolve));
    await adapter.send(
      { ...message(), id: "next" },
      { text: "Authoritative answer", final: true, reset: true },
    );
    expect(posts.at(-1).content_raw).toBe("\nAuthoritative answer\n");
  });
  it("QQ reply lifetime abort clears hold keepalive and ignores an old in-flight frame", async () => {
    const posts: any[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        if (String(url).includes("getAppAccessToken"))
          return json({ access_token: "a" });
        posts.push(JSON.parse(init.body));
        if (posts.length === 1) await gate;
        return json({ id: "sid" });
      }),
    );
    const adapter = qq.createQqAdapter(
      makeAccount("qq", {
        app_id: "a",
        secret: "s",
        stream_throttle_ms: 0,
        stream_hold_keepalive_s: 0.01,
      }),
      makeHost(),
    );
    resources.push(() => adapter.stop());
    const lifetime = new AbortController();
    await adapter.beginReply?.(message(), lifetime.signal);
    await new Promise((resolve) => setImmediate(resolve));
    expect(posts).toHaveLength(1);
    lifetime.abort();
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(posts).toHaveLength(1);
  });
  it("QQ QR binding retries a transient poll and consumes expired or decrypted credentials", async () => {
    let key!: Buffer,
      polls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input, init) => {
        if (String(input).includes("create_bind_task")) {
          key = Buffer.from(JSON.parse(init.body).key, "base64");
          return json({ data: { task_id: "task" } });
        }
        polls++;
        if (polls === 1) throw new Error("transient network");
        if (polls === 2) return json({ data: { status: 3 } });
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", key, iv);
        return json({
          data: {
            status: 2,
            bot_appid: "appid",
            bot_encrypt_secret: Buffer.concat([
              iv,
              cipher.update("secret"),
              cipher.final(),
              cipher.getAuthTag(),
            ]).toString("base64"),
            user_openid: "owner",
          },
        });
      }),
    );
    const adapter = qq.createQqAdapter(makeAccount("qq"), makeHost());
    resources.push(() => adapter.stop());
    const first = await adapter.setup!({ action: "begin" });
    expect(first.qrUrl).toContain("task_id=task");
    await expect(
      adapter.setup!({ action: "poll", token: first.token }),
    ).rejects.toThrow("transient");
    expect(
      await adapter.setup!({ action: "poll", token: first.token }),
    ).toEqual({ status: "expired" });
    const second = await adapter.setup!({ action: "begin" });
    expect(
      await adapter.setup!({ action: "poll", token: second.token }),
    ).toMatchObject({
      status: "success",
      fields: { app_id: "appid", secret: "secret", user_openid: "owner" },
    });
    expect(
      await adapter.setup!({ action: "poll", token: second.token }),
    ).toEqual({ status: "expired" });
  });
  it("QQ local generic guild files remain visible while native C2C uploads preserve bytes", async () => {
    const posts: any[] = [];
    let refused = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        if (String(url).includes("getAppAccessToken"))
          return json({ access_token: "a" });
        if (String(url) === "https://cdn.test/image")
          return new Response("DOWNLOADED");
        const body = JSON.parse(init.body);
        posts.push({ url, body });
        if (String(url).endsWith("/files")) {
          if (body.url && !refused) {
            refused = true;
            return json({}, 400);
          }
          return json({ file_info: "uploaded" });
        }
        return json({ id: "sent" });
      }),
    );
    const adapter = qq.createQqAdapter(
      {
        ...makeAccount("qq", { app_id: "a", secret: "s" }),
        responseMode: "invoke",
      },
      makeHost(),
    );
    resources.push(() => adapter.stop());
    await adapter.send(message(), {
      text: "",
      final: true,
      attachments: [
        { name: "a.png", kind: "image", url: "https://cdn.test/image" },
        { name: "b.png", kind: "image", data: Buffer.from("PNGBYTES") },
      ],
    });
    expect(
      posts
        .filter((post) => String(post.url).endsWith("/files"))
        .map((post) => post.body.file_data || post.body.url),
    ).toEqual([
      "https://cdn.test/image",
      Buffer.from("DOWNLOADED").toString("base64"),
      Buffer.from("PNGBYTES").toString("base64"),
    ]);
    expect(posts.filter((post) => post.body.msg_type === 7)).toHaveLength(2);
    await adapter.send(message("channel"), {
      text: "",
      final: true,
      attachments: [
        { name: "report.pdf", kind: "file", data: Buffer.from("PDF") },
      ],
    });
    expect(posts.at(-1).body.content).toContain("local file");
    expect(posts.at(-1).body.content).toContain("report.pdf");
  });
  it.each(["weixin", "qq", "yuanbao", "xiaoyi"] as const)(
    "media platform defaults and explicit display constraints %s",
    (kind) => {
      const account = makeAccount(kind);
      const defaults = constraintsFor(account);
      const rates = {
        weixin: [5, 60],
        qq: [20, 60],
        yuanbao: [2, 5],
        xiaoyi: [20, 60],
      };
      expect(defaults.send_rate_limit).toEqual(rates[kind]);
      if (kind === "weixin")
        expect(defaults).toMatchObject({
          reply_timeout: 5,
          timeout_strategy: "placeholder",
          typing_keepalive_interval: 5,
          show_thinking: false,
        });
      expect(
        constraintsFor({
          ...account,
          showThinking: true,
          fields: {
            constraints: {
              reply_timeout: 9,
              send_rate_limit: [3, 4],
              show_thinking: true,
            },
          },
        }),
      ).toMatchObject({
        reply_timeout: 9,
        send_rate_limit: [3, 4],
        show_thinking: true,
      });
    },
  );
  it("Weixin TestWeixinTyping.test_send_typing_posts_to_ilink_endpoint", async () => {
    const posts: Array<{ url: string; body: any; headers: any }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        posts.push({
          url,
          body: JSON.parse(String(init?.body)),
          headers: init?.headers,
        });
        return json(
          url.endsWith("getconfig")
            ? { ret: 0, typingTicket: "ticket" }
            : { ret: 0 },
        );
      }),
    );
    const adapter = createWeixinAdapter(
      makeAccount("weixin", {
        account_id: "acc",
        token: "tok",
        base_url: "https://ilink.test",
      }),
      makeHost(),
    );
    resources.push(() => adapter.stop());
    await (
      adapter as typeof adapter & {
        typing(message: ChannelMessage): Promise<void>;
      }
    ).typing({ ...message(), metadata: { account_id: "acc" } });
    expect(posts.find((post) => post.url.endsWith("sendtyping"))).toMatchObject(
      {
        body: { ilink_user_id: "user", typing_ticket: "ticket", status: 1 },
        headers: {
          Authorization: "Bearer tok",
          AuthorizationType: "ilink_bot_token",
        },
      },
    );
  });
  it("Weixin parses text empty images files and encrypted PDF bytes with account context", async () => {
    const key = Buffer.from("00112233445566778899aabbccddeeff", "hex");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (url: string) =>
          new Response(
            url.includes("encrypted_query_param")
              ? encryptWeixinMedia(Buffer.from("%PDF-1.7"), key)
              : Buffer.from("plain"),
            { headers: { "content-type": "application/octet-stream" } },
          ),
      ),
    );
    const adapter = createWeixinAdapter(
      makeAccount("weixin", { account_id: "acc", token: "token" }),
      makeHost(),
    ) as any;
    resources.push(() => adapter.stop());
    const identity = { id: "acc", token: "token", base: "https://ilink.test" };
    const parsed = await adapter.inbound(identity, {
      message_id: "m",
      from_user_id: "user",
      context_token: "live",
      item_list: [
        { type: 1, text_item: { text: "hello weixin" } },
        { type: 2, image_item: { url: "https://cdn.test/image" } },
        {
          type: 4,
          file_item: {
            file_name: "doc.pdf",
            media: {
              encrypt_query_param: "encrypted",
              aes_key: key.toString("hex"),
            },
          },
        },
      ],
    });
    expect(parsed).toMatchObject({
      text: "hello weixin",
      conversationId: "acc:user",
      metadata: {
        account_id: "acc",
        from_user_id: "user",
        context_token: "live",
      },
    });
    expect(parsed.attachments[0]).toMatchObject({
      kind: "image",
      data: Buffer.from("plain"),
    });
    expect(parsed.attachments[1]).toMatchObject({
      kind: "file",
      name: "doc.pdf",
      data: Buffer.from("%PDF-1.7"),
      mimeType: "application/pdf",
    });
    expect(
      await adapter.inbound(identity, {
        message_id: "empty",
        from_user_id: "user",
        item_list: [],
      }),
    ).toMatchObject({ text: "", attachments: [] });
    expect(
      await adapter.inbound(identity, {
        message_id: "m",
        from_user_id: "user",
        item_list: [],
      }),
    ).toBeUndefined();
  });
  it("Weixin account selection and fresh context win over stale reply metadata", async () => {
    const posts: any[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        posts.push({
          url,
          body: JSON.parse(String(init?.body)),
          headers: init?.headers,
        });
        return json({ ret: 0 });
      }),
    );
    const adapter = createWeixinAdapter(
      makeAccount("weixin", {
        accounts: [
          { account_id: "first", token: "one", base_url: "https://one.test" },
          { account_id: "second", token: "two", base_url: "https://two.test" },
        ],
      }),
      makeHost(),
    ) as any;
    resources.push(() => adapter.stop());
    await adapter.probe();
    expect(
      posts
        .filter((post) => post.url.endsWith("getupdates"))
        .map((post) => post.headers.Authorization),
    ).toEqual(["Bearer one", "Bearer two"]);
    await adapter.inbound(
      { id: "second", token: "two", base: "https://two.test" },
      {
        message_id: "m",
        from_user_id: "user",
        context_token: "fresh",
        item_list: [],
      },
    );
    await adapter.send(
      {
        ...message(),
        metadata: { account_id: "second", context_token: "stale" },
      },
      { text: "ping", final: true },
    );
    const sent = posts.find((post) => post.url.endsWith("sendmessage"));
    expect(sent.url).toBe("https://two.test/ilink/bot/sendmessage");
    expect(sent.body.msg).toMatchObject({
      to_user_id: "user",
      context_token: "fresh",
      item_list: [{ type: 1, text_item: { text: "ping" } }],
    });
  });
  it("Weixin TestWeixinChannelUnit.test_poll_session_expired_pauses", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => json({ ret: -14 }));
    vi.stubGlobal("fetch", fetch);
    const host = makeHost();
    const adapter = createWeixinAdapter(
      makeAccount("weixin", { token: "token", account_id: "acc" }),
      host,
    );
    resources.push(() => adapter.stop());
    await adapter.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(host.status).toHaveBeenCalledWith("error", "authorization_expired");
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body).toMatchObject({
      get_updates_buf: "",
      longpolling_timeout_ms: 35000,
    });
    await adapter.stop();
  });
  it("Weixin TestWeixinTyping.test_send_typing_silent_when_no_account", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const adapter = createWeixinAdapter(
      makeAccount("weixin", { accounts: [] }),
      makeHost(),
    );
    await adapter.typing?.(message());
    expect(fetch).not.toHaveBeenCalled();
    await expect(adapter.probe()).rejects.toThrow("token");
    await adapter.stop();
  });
  it.each([-14, -2])(
    "Weixin stale context retry %s discards only the rejected context",
    async (code) => {
      const sends: any[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url, init) => {
          if (String(url).endsWith("sendmessage")) {
            sends.push(JSON.parse(init.body));
            return sends.length === 1 ? json({ ret: code }) : json({ ret: 0 });
          }
          return json({});
        }),
      );
      const adapter = createWeixinAdapter(
        makeAccount("weixin", { account_id: "acc", token: "t" }),
        makeHost(),
      );
      resources.push(() => adapter.stop());
      await adapter.send(
        { ...message(), metadata: { context_token: "stale" } },
        { text: "ping", final: true },
      );
      expect(sends.map((item) => item.msg.context_token)).toEqual([
        "stale",
        null,
      ]);
      expect(sends[1].msg.item_list[0].text_item.text).toBe("ping");
    },
  );
  it.each([
    ["image", 1, 2],
    ["file", 3, 4],
  ] as const)(
    "Weixin local %s upload uses native encrypted media",
    async (kind, mediaType, itemType) => {
      const calls: any[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url, init) => {
          calls.push({ url, init });
          if (String(url).endsWith("getuploadurl"))
            return json({ upload_full_url: "https://cdn.test/upload" });
          if (String(url).endsWith("/upload"))
            return new Response("", {
              headers: { "x-encrypted-param": "encrypted" },
            });
          return json({ ret: 0 });
        }),
      );
      const adapter = createWeixinAdapter(
        makeAccount("weixin", { account_id: "a", token: "t" }),
        makeHost(),
      );
      resources.push(() => adapter.stop());
      await adapter.send(message(), {
        text: "",
        final: true,
        attachments: [
          {
            name: kind === "image" ? "image.png" : "paper.pdf",
            kind,
            data: Buffer.from("WEIXINBYTES"),
          },
        ],
      });
      expect(
        JSON.parse(
          calls.find((call) => call.url.endsWith("getuploadurl")).init.body,
        ).media_type,
      ).toBe(mediaType);
      const items = JSON.parse(
        calls.find((call) => call.url.endsWith("sendmessage")).init.body,
      ).msg.item_list;
      expect(items[0].type).toBe(itemType);
      if (kind === "file")
        expect(items[0].file_item.file_name).toBe("paper.pdf");
      expect(
        calls.find((call) => call.url.endsWith("/upload")).init.body.byteLength,
      ).toBeGreaterThan(11);
    },
  );
  it("Yuanbao standalone probe authenticates a real local socket without dispatching messages", async () => {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(server, "listening");
    resources.push(async () => {
      for (const client of server.clients) client.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const url = `ws://127.0.0.1:${(server.address() as { port: number }).port}`;
    const frames: any[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json({
          data: { token: "token", bot_id: "bot", source: "web", duration: 600 },
        }),
      ),
    );
    server.on("connection", (socket) =>
      socket.on("message", (data) => {
        const frame = yuanbaoWire.decodeYuanbaoFrame(
          Buffer.from(data as Buffer),
        );
        frames.push(frame);
        socket.send(
          yuanbaoWire.yuanbaoFrame(
            { ...frame.head, type: 1 },
            yuanbaoWire.yuanbaoField(1, 0),
          ),
        );
      }),
    );
    const host = makeHost();
    const adapter = createYuanbaoAdapter(
      makeAccount("yuanbao", {
        app_key: "key",
        app_secret: "secret",
        ws_url: url,
        routeEnv: "test",
        operationSystem: "darwin",
      }),
      host,
    );
    resources.push(() => adapter.stop());
    await adapter.probe();
    expect(frames[0].head.command).toBe("auth-bind");
    expect(frames[0].data.toString()).toContain("token");
    const auth = yuanbaoWire.yuanbaoFields(frames[0].data);
    expect(yuanbaoWire.yuanbaoBytes(auth, 5).toString()).toBe("test");
    expect(
      yuanbaoWire
        .yuanbaoBytes(
          yuanbaoWire.yuanbaoFields(yuanbaoWire.yuanbaoBytes(auth, 3)),
          2,
        )
        .toString(),
    ).toBe("darwin");
    expect(host.receive).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(server.clients.size).toBe(0));
  });
  it("Xiaoyi TestXiaoyiChannelUnit.test_parse_inbound", () => {
    const parsed = parseXiaoyiMessage({
      id: "msg-001",
      params: {
        id: "task-001",
        sessionId: "sess-001",
        message: { parts: [{ kind: "text", text: "hello xiaoyi" }] },
      },
    });
    expect(parsed).toMatchObject({
      id: "msg-001",
      conversationId: "sess-001",
      text: "hello xiaoyi",
      metadata: { task_id: "task-001" },
    });
  });
  it("Yuanbao test_parse_yuanbao_rich_media_message_normalizes_urls", () => {
    const parsed = parseYuanbaoMessage({
      from_account: "u",
      msg_id: "media",
      msg_body: [
        {
          msg_type: "TIMImageElem",
          msg_content: { image_info_array: [{ url: "//cdn.test/a.png" }] },
        },
        {
          msg_type: "TIMFileElem",
          msg_content: { url: "files.test/a.pdf", file_name: "a.pdf" },
        },
        { msg_type: "TIMSoundElem", msg_content: { url: "/voice.amr" } },
        {
          msg_type: "TIMVideoFileElem",
          msg_content: { url: "https://cdn.test/v.mp4" },
        },
      ],
    })!;
    expect(parsed.attachments?.map((item) => [item.kind, item.url])).toEqual([
      ["image", "https://cdn.test/a.png"],
      ["file", "https://files.test/a.pdf"],
      ["audio", "https://bot.yuanbao.tencent.com/voice.amr"],
      ["video", "https://cdn.test/v.mp4"],
    ]);
  });
  it("Yuanbao test_resource_id_from_url_ignores_malformed_url", () => {
    expect(
      yuanbaoResourceId(
        "https://hunyuan.tencent.com/download?resourceId=resource-1",
      ),
    ).toBe("resource-1");
    expect(
      yuanbaoResourceId("https://[invalid/download?resourceId=resource-1"),
    ).toBe("");
  });
  it.each([{ app_key: "key" }, { token: "legacy", bot_id: "bot" }])(
    "Yuanbao missing app credentials never start a network request %j",
    async (fields) => {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      const adapter = createYuanbaoAdapter(
        makeAccount("yuanbao", fields),
        makeHost(),
      );
      resources.push(() => adapter.stop());
      await expect(adapter.probe()).rejects.toThrow("app key");
      expect(fetch).not.toHaveBeenCalled();
    },
  );
  it.each([false, true])(
    "Yuanbao C2C/group text identity and legacy metadata group=%s",
    (group) => {
      const result = parseYuanbaoMessage(
        {
          from_account: "user-1",
          group_code: group ? "group-1" : "",
          sender_nickname: "Alice",
          msg_id: "msg-1",
          callback_command: group
            ? "Group.CallbackAfterSendMsg"
            : "C2C.CallbackAfterSendMsg",
          msg_body: [
            { msg_type: "TIMTextElem", msg_content: { text: "hello" } },
          ],
          log_ext: { trace_id: "trace-1" },
        },
        "bot-1",
      )!;
      expect(result).toMatchObject({
        conversationId: group ? "group-1" : "user-1",
        senderId: "user-1",
        group,
        text: "hello",
        metadata: {
          reply_to_account: "user-1",
          bot_id: "bot-1",
          trace_id: "trace-1",
        },
      });
      expect(
        parseYuanbaoMessage({
          from_user: "user-1",
          conversation_id: "conv-1",
          message_id: "msg-1",
          content: { text: "legacy hello" },
        }),
      ).toMatchObject({
        text: "legacy hello",
        metadata: { conversation_id: "conv-1", message_id: "msg-1" },
      });
    },
  );
  it.each(["qq", "yuanbao"] as const)(
    "native typing remains a safe no-op for %s",
    async (kind) => {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      const factory = kind === "qq" ? qq.createQqAdapter : createYuanbaoAdapter;
      const adapter = factory(makeAccount(kind), makeHost());
      await adapter.typing?.(message());
      expect(fetch).not.toHaveBeenCalled();
      await adapter.stop();
    },
  );
  it.each([false, true])(
    "Yuanbao text route and cloud failure group=%s",
    async (group) => {
      const adapter = createYuanbaoAdapter(
        makeAccount("yuanbao", { app_key: "key", app_secret: "secret" }),
        makeHost(),
      ) as any;
      resources.push(() => adapter.stop());
      adapter.token = {
        value: "t",
        bot: "bot-from-token",
        source: "web",
        expires: Date.now() + 60000,
      };
      const calls: any[] = [];
      adapter.request = vi.fn(async (command, module, payload, wait) => {
        calls.push({ command, module, payload, wait });
        return Buffer.alloc(0);
      });
      await adapter.send(
        {
          ...message(group ? "group" : "c2c"),
          group,
          metadata: {
            msg_id: "reply-msg",
            reply_to_account: "user",
            group_code: group ? "group" : "",
            bot_id: "wrong-inbound-bot",
          },
        },
        { text: "hello", final: true },
      );
      expect(calls[0].command).toBe(
        group ? "send_group_message" : "send_c2c_message",
      );
      expect(calls[0].module).toBe("yuanbao_openclaw_proxy");
      expect(calls[0].payload.toString()).toContain("bot-from-token");
      expect(calls[0].payload.toString()).not.toContain("wrong-inbound-bot");
      if (!group)
        expect(calls[0].payload.toString()).not.toContain("reply-msg");
      expect(calls[1].wait).toBe(false);
      adapter.request.mockImplementation(async (command) =>
        command.includes("message")
          ? yuanbaoWire.yuanbaoField(1, 1692501)
          : Buffer.alloc(0),
      );
      await expect(
        adapter.send(message(), { text: "hello", final: true }),
      ).rejects.toThrow("deliver");
    },
  );
  it("Yuanbao protocol roundtrip and image info preserve complete business fields", () => {
    const frame = yuanbaoWire.decodeYuanbaoFrame(
      yuanbaoWire.yuanbaoFrame({
        command: "ping",
        module: "conn_access",
        id: "req-1",
        sequence: 7,
      }),
    );
    expect(frame.head).toMatchObject({
      type: 0,
      command: "ping",
      module: "conn_access",
      id: "req-1",
      sequence: 7,
    });
    const bytes = yuanbaoWire.yuanbaoMessagePayload({
      id: "m",
      from: "bot",
      to: "user",
      group: false,
      body: [
        {
          msg_type: "TIMImageElem",
          msg_content: {
            uuid: "image-uuid",
            image_format: 3,
            image_info_array: [
              {
                type: 1,
                size: 123,
                width: 16,
                height: 9,
                url: "https://cos.test/image.png",
              },
            ],
          },
        },
      ],
    });
    const elem = yuanbaoWire.yuanbaoFields(
      yuanbaoWire.yuanbaoBytes(yuanbaoWire.yuanbaoFields(bytes), 5),
    );
    const content = yuanbaoWire.yuanbaoFields(
      yuanbaoWire.yuanbaoBytes(elem, 2),
    );
    const image = yuanbaoWire.yuanbaoFields(
      yuanbaoWire.yuanbaoBytes(content, 8),
    );
    expect(yuanbaoWire.yuanbaoBytes(elem, 1).toString()).toBe("TIMImageElem");
    expect(yuanbaoWire.yuanbaoBytes(content, 2).toString()).toBe("image-uuid");
    expect(
      [1, 2, 3, 4].map((key) => yuanbaoWire.yuanbaoNumber(image, key)),
    ).toEqual([1, 123, 16, 9]);
    expect(yuanbaoWire.yuanbaoBytes(image, 5).toString()).toBe(
      "https://cos.test/image.png",
    );
  });
  it("Yuanbao test_fetch_remote_media_refreshes_token_on_resource_download_401", async () => {
    const calls: Array<{ url: string; headers: any }> = [];
    let signs = 0,
      resolves = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, headers: init?.headers });
        if (url.endsWith("sign-token"))
          return json({
            data: {
              token: ++signs === 1 ? "stale" : "fresh",
              bot_id: "bot",
              source: "web",
              duration: 600,
            },
          });
        if (url.includes("/api/resource/v1/download"))
          return ++resolves === 1
            ? json({}, 401)
            : json({ data: { realUrl: "https://cos.test/a.pdf" } });
        return new Response("%PDF-1.7", {
          headers: { "content-type": "application/pdf" },
        });
      }),
    );
    const adapter = createYuanbaoAdapter(
      makeAccount("yuanbao", { app_key: "key", app_secret: "secret" }),
      makeHost(),
    );
    resources.push(() => adapter.stop());
    const response = await (adapter as any).download(
      "https://hunyuan.tencent.com/download?resourceId=resource-2",
    );
    expect(await response.text()).toBe("%PDF-1.7");
    expect(
      calls
        .filter((call) => call.url.includes("/api/resource/v1/download"))
        .map((call) => call.headers["X-Token"]),
    ).toEqual(["stale", "fresh"]);
    expect(calls.at(-1)).toMatchObject({
      url: "https://cos.test/a.pdf",
      headers: {},
    });
  });
  it.each(["url", "local"])(
    "Yuanbao media failure %s remains visible and uses native URL when possible",
    async (mode) => {
      const adapter = createYuanbaoAdapter(
        makeAccount("yuanbao", { app_key: "key", app_secret: "secret" }),
        makeHost(),
      ) as any;
      resources.push(() => adapter.stop());
      adapter.token = {
        value: "token",
        bot: "bot",
        source: "web",
        expires: Date.now() + 60000,
      };
      adapter.upload = vi.fn(async () => {
        throw new Error("fixture upload failed");
      });
      const requests: any[] = [];
      adapter.request = vi.fn(async (command, _module, payload) => {
        requests.push({ command, payload });
        return Buffer.alloc(0);
      });
      await adapter.send(
        { ...message(), metadata: { reply_to_account: "u" } },
        {
          text: "",
          final: true,
          attachments: [
            {
              name: "report.pdf",
              kind: "file",
              ...(mode === "url"
                ? { url: "//cdn.test/report.pdf" }
                : { data: Buffer.from("bytes") }),
            },
          ],
        },
      );
      const sent = requests.find(
        (request) => request.command === "send_c2c_message",
      );
      expect(sent).toBeDefined();
      expect(sent.payload.toString()).toContain(
        mode === "url"
          ? "https://cdn.test/report.pdf"
          : "local file upload failed",
      );
      expect(sent.payload.toString()).toContain("report.pdf");
    },
  );
  it("Yuanbao failed image upload preserves a native image URL body", async () => {
    const adapter = createYuanbaoAdapter(
      makeAccount("yuanbao", { app_key: "a", app_secret: "s" }),
      makeHost(),
    ) as any;
    resources.push(() => adapter.stop());
    adapter.token = {
      value: "t",
      bot: "bot",
      source: "web",
      expires: Date.now() + 60000,
    };
    adapter.upload = vi.fn(async () => {
      throw new Error("upload failed");
    });
    const requests: any[] = [];
    adapter.request = vi.fn(async (command, _module, payload) => {
      requests.push({ command, payload });
      return Buffer.alloc(0);
    });
    await adapter.send(message(), {
      text: "",
      final: true,
      attachments: [
        {
          name: "image.png",
          kind: "image",
          mimeType: "image/png",
          url: "//cdn.test/image.png",
        },
      ],
    });
    const fields = yuanbaoWire.yuanbaoFields(requests[0].payload);
    const element = yuanbaoWire.yuanbaoFields(
      yuanbaoWire.yuanbaoBytes(fields, 5),
    );
    expect(yuanbaoWire.yuanbaoBytes(element, 1).toString()).toBe(
      "TIMImageElem",
    );
    expect(requests[0].payload.toString()).toContain(
      "https://cdn.test/image.png",
    );
  });
  it.each([
    {
      apiDomain: "https://custom.test/",
      wsUrl: "https://custom.test/ws",
      operationSystem: "darwin",
      routeEnv: "test",
    },
    {
      api_domain: "https://custom.test/",
      ws_url: "https://custom.test/ws",
      operation_system: "darwin",
      route_env: "test",
    },
    {
      api_base: "custom.test",
      wsUrl: "https://custom.test/ws",
      app_operation_system: "darwin",
      routeEnv: "test",
    },
  ])(
    "Yuanbao config aliases and signed token headers retain the frontend contract %j",
    async (fields) => {
      const calls: any[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url, init) => {
          calls.push({
            url,
            body: JSON.parse(init.body),
            headers: init.headers,
          });
          return json({
            data: { token: "token", bot_id: "bot", duration: 600 },
          });
        }),
      );
      const adapter = createYuanbaoAdapter(
        makeAccount("yuanbao", {
          appKey: " key ",
          appSecret: " secret ",
          ...fields,
        }),
        makeHost(),
      ) as any;
      resources.push(() => adapter.stop());
      await adapter.signToken();
      expect(calls[0].url).toBe(
        "https://custom.test/api/v5/robotLogic/sign-token",
      );
      expect(calls[0].body.app_key).toBe("key");
      expect(calls[0].body.signature).toBe(
        yuanbaoWire.yuanbaoSignature(
          "secret",
          calls[0].body.nonce,
          calls[0].body.timestamp,
          "key",
        ),
      );
      expect(calls[0].headers).toMatchObject({
        "X-OperationSystem": "darwin",
        "X-Route-Env": "test",
        "X-Instance-Id": "17",
      });
      expect(adapter.wsUrl).toBe("wss://custom.test/ws");
    },
  );
});

describe("Octop QQ stream primitives", () => {
  it.each([
    [
      "TestThinkTags.test_extract_and_strip_complete_block",
      "<think>内部推理</think>下面是新闻",
      "下面是新闻",
    ],
    [
      "TestThinkTags.test_strip_closing_marker_without_open",
      "hidden</think>可见回答",
      "可见回答",
    ],
    ["TestThinkTags.test_strip_unclosed_open", "可见<think>还在想", "可见"],
    [
      "TestThinkTags.test_strip_preserves_markdown_newlines",
      "## 五\n\n",
      "## 五\n\n",
    ],
  ])("%s", (_id, input, expected) => {
    expect(qq.stripThinkTags(input)).toBe(expected);
    if (input.includes("内部推理"))
      expect(qq.extractThinkBlocks(input)).toBe("内部推理");
    expect(qq.stripThinkTags("\n")).toBe("\n");
  });
  it.each([
    ["TestReconcile.test_empty_accepted_uses_incoming", "", "Hi", "Hi"],
    ["TestReconcile.test_prefix_continues", "Hel", "Hello", "Hello"],
    [
      "TestReconcile.test_shorter_incoming_keeps_accepted",
      "Hello",
      "Hel",
      "Hello",
    ],
    [
      "TestReconcile.test_diverged_keeps_accepted_plus_new_tail",
      "abc",
      "xy",
      "abcxy",
    ],
    [
      "TestReconcile.test_newline_hold_is_kept_when_answer_arrives",
      "\n",
      "hello",
      "\nhello",
    ],
  ])("%s", (_id, accepted, incoming, expected) => {
    expect(qq.reconcileStreamText(accepted, incoming)).toBe(expected);
    expect(qq.reconcileStreamText("\nHello", "Hello")).toBe("\nHello");
  });
  it("TestStreamSession.test_drain_sends_latest_full_text_then_done", async () => {
    const frames: any[] = [];
    const session = new QqStreamSession(
      async (frame) => {
        frames.push(frame);
        return "sid";
      },
      new AbortController().signal,
      0,
    );
    session.offer("Hel");
    session.offer("Hello");
    await session.finish("Hello");
    expect(frames.map((frame) => [frame.text, frame.state])).toEqual([
      ["Hello", 1],
      ["Hello", 10],
    ]);
    expect(session.streamId).toBe("sid");
    expect(session.index).toBe(2);
    expect(new Set(frames.map((frame) => frame.sequence)).size).toBe(1);
  });
  it("TestStreamSession.test_failed_generating_frame_stops_drain", async () => {
    const send = vi.fn(async () => {
      throw new Error("40034021");
    });
    const session = new QqStreamSession(send, new AbortController().signal, 0);
    session.offer("Hello");
    await session.finish("Hello");
    expect(session.failed).toBe(true);
    expect(session.sent).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("TestStreamSession.test_throttle_coalesces_pending_into_one_frame", async () => {
    vi.useFakeTimers();
    const frames: any[] = [];
    const session = new QqStreamSession(
      async (frame) => {
        frames.push(frame);
        return "sid";
      },
      new AbortController().signal,
      400,
    );
    session.offer("A");
    await vi.advanceTimersByTimeAsync(0);
    session.offer("AB");
    session.offer("ABC");
    await vi.advanceTimersByTimeAsync(400);
    await session.finish("ABC");
    expect(
      frames.filter((frame) => frame.state === 1).map((frame) => frame.text),
    ).toEqual(["A", "ABC"]);
  });
  it("TestStreamSession.test_closing_drops_pending_before_done", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const frames: any[] = [];
    const session = new QqStreamSession(
      async (frame) => {
        frames.push(frame);
        if (frame.state === 1) await gate;
        return "sid";
      },
      new AbortController().signal,
      0,
    );
    session.offer("one");
    await Promise.resolve();
    await Promise.resolve();
    session.offer("two");
    const finished = session.finish("one", true);
    expect(session.closing).toBe(true);
    expect(session.pending).toBeUndefined();
    release();
    await finished;
    expect(frames.map((frame) => [frame.text, frame.state])).toEqual([
      ["one", 1],
      ["one", 10],
    ]);
  });
  it("TestStreamSession.test_offer_during_in_flight_hold_keeps_newline_prefix", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const frames: any[] = [];
    const session = new QqStreamSession(
      async (frame) => {
        frames.push(frame);
        if (frame.text === "\n") await gate;
        return "sid";
      },
      new AbortController().signal,
      0,
    );
    session.offer("\n");
    await Promise.resolve();
    await Promise.resolve();
    session.offer("Hello");
    release();
    await session.finish("\nHello");
    expect(frames.at(-1).text).toBe("\nHello");
    expect(frames.some((frame) => frame.text === "\n")).toBe(true);
  });
  it("TestStreamSession.test_stream_msg_seq_wraps", () => {
    let previous = nextStreamSequence();
    for (let i = 0; i < 65537; i++) {
      const next = nextStreamSequence();
      expect(next).toBe((previous + 1) % 65536);
      previous = next;
    }
  });
});

// Reference tests/channels/test_qq_stream_blocks.py: all original literal and monotonic vectors.
const markdownVectors = [
  { id: "TestStableMarkdownPrefix.test_empty", cases: [["", ""]] },
  {
    id: "TestStableMarkdownPrefix.test_incomplete_paragraph_is_held",
    cases: [
      ["你好，我是助手", ""],
      ["你好，我是助手\n还在写", ""],
    ],
  },
  {
    id: "TestStableMarkdownPrefix.test_paragraph_closes_on_blank_line",
    cases: [["导语一段。\n\n", "导语一段。\n\n"]],
  },
  {
    id: "TestStableMarkdownPrefix.test_heading_then_incomplete_body",
    cases: [["## 一、通用能力\n\n还在写", "## 一、通用能力\n\n"]],
  },
  {
    id: "TestStableMarkdownPrefix.test_heading_requires_newline",
    cases: [
      ["## 一、通", ""],
      ["## 一、通用能力\n", "## 一、通用能力\n"],
    ],
  },
  {
    id: "TestStableMarkdownPrefix.test_list_items_extend_one_by_one",
    cases: [
      ["- **写作", ""],
      ["- **写作**：文章、报告\n", "- **写作**：文章、报告\n"],
      ["- **写作**：文章、报告\n- **总结", "- **写作**：文章、报告\n"],
      [
        "- **写作**：文章、报告\n- **总结**：长文要点\n",
        "- **写作**：文章、报告\n- **总结**：长文要点\n",
      ],
    ],
  },
  {
    id: "TestStableMarkdownPrefix.test_ordered_list_and_blockquote",
    cases: [
      ["1. 第一项\n> 引用一行\n", "1. 第一项\n> 引用一行\n"],
      ["1. 第一项\n> 引用还在", "1. 第一项\n"],
    ],
  },
  {
    id: "TestStableMarkdownPrefix.test_table_held_until_first_data_row",
    cases: [
      ["## 五、专业模块\n\n| 能力 | 说明 |\n", "## 五、专业模块\n\n"],
      [
        "## 五、专业模块\n\n| 能力 | 说明 |\n| --- | --- |\n",
        "## 五、专业模块\n\n",
      ],
      [
        "## 五、专业模块\n\n| 能力 | 说明 |\n| --- | --- |\n| 意图路由 | 判断请求类型 |\n",
        "## 五、专业模块\n\n| 能力 | 说明 |\n| --- | --- |\n| 意图路由 | 判断请求类型 |\n",
      ],
    ],
  },
  {
    id: "TestStableMarkdownPrefix.test_table_holds_incomplete_last_row",
    cases: [
      [
        "| 类别 | 可选能力 |\n| --- | --- |\n| 文档办公 | PowerPoint |\n| 技术 / 开发",
        "| 类别 | 可选能力 |\n| --- | --- |\n| 文档办公 | PowerPoint |\n",
      ],
      [
        "| 类别 | 可选能力 |\n| --- | --- |\n| 文档办公 | PowerPoint |\n| 技术 / 开发 | Docker |\n",
        "| 类别 | 可选能力 |\n| --- | --- |\n| 文档办公 | PowerPoint |\n| 技术 / 开发 | Docker |\n",
      ],
    ],
  },
  {
    id: "TestStableMarkdownPrefix.test_compact_separator_and_alignment",
    cases: [
      [
        "| a | b |\n|---|---:|\n| 1 | 2 |\n",
        "| a | b |\n|---|---:|\n| 1 | 2 |\n",
      ],
      ["| a | b |\n|-|-|\n| 1 | 2 |\n", "| a | b |\n|-|-|\n| 1 | 2 |\n"],
    ],
  },
  {
    id: "TestStableMarkdownPrefix.test_two_tables_second_held",
    cases: [
      [
        "| 能力 | 说明 |\n| --- | --- |\n| 意图路由 | 分派流程 |\n\n## 六、扩展\n\n| 类别 | 可选能力 |\n| --- | --- |\n",
        "| 能力 | 说明 |\n| --- | --- |\n| 意图路由 | 分派流程 |\n\n## 六、扩展\n\n",
      ],
    ],
  },
  {
    id: "TestStableMarkdownPrefix.test_fenced_code_held_until_close",
    cases: [
      ["```python\nprint(1)\n", ""],
      ["```python\nprint(1)\n```\n", "```python\nprint(1)\n```\n"],
    ],
  },
  {
    id: "TestStableMarkdownPrefix.test_hr_and_tilde_fence",
    cases: [
      [
        "上文\n\n***\n\n~~~text\nok\n~~~\n",
        "上文\n\n***\n\n~~~text\nok\n~~~\n",
      ],
    ],
  },
  {
    id: "TestStableMarkdownPrefix.test_prefix_is_monotonic",
    cases: [
      ["## 五\n\n", "## 五\n\n"],
      ["## 五\n\n| 能力 | 说明 |\n", "## 五\n\n"],
      ["## 五\n\n| 能力 | 说明 |\n| --- | --- |\n", "## 五\n\n"],
      [
        "## 五\n\n| 能力 | 说明 |\n| --- | --- |\n| 意图路由 | 一 |\n",
        "## 五\n\n| 能力 | 说明 |\n| --- | --- |\n| 意图路由 | 一 |\n",
      ],
      [
        "## 五\n\n| 能力 | 说明 |\n| --- | --- |\n| 意图路由 | 一 |\n| 问答",
        "## 五\n\n| 能力 | 说明 |\n| --- | --- |\n| 意图路由 | 一 |\n",
      ],
    ],
  },
];
describe("Octop QQ stable Markdown", () => {
  for (const vector of markdownVectors)
    it(vector.id, () => {
      for (const [input, expected] of vector.cases)
        expect(
          (
            qq as typeof qq & { stableMarkdownPrefix(text: string): string }
          ).stableMarkdownPrefix(input),
        ).toBe(expected);
    });
});
