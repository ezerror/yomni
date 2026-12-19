/**
 * Behavior cases adapted from octop-gateway 1.0.0 tests/test_manager.py,
 * test_models.py, test_utils.py, test_push_routing.py and test_octop_harness_backend.py.
 * MIT License — Copyright (c) 2026 Octop
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChannelRuntime, type ChannelRuntimePorts } from "../../src/runtime";
import { ChannelStore } from "../../src/store";
import { createTelegramAdapter } from "../../src/adapters/telegram";
import { createFeishuAdapter } from "../../src/adapters/feishu";
import { parseWecomMessage } from "../../src/adapters/wecom";
import {
  CHANNEL_KINDS,
  type ChannelAccount,
  type ChannelAdapterFactory,
  type ChannelAdapterHost,
  type ChannelMessage,
  type ChannelReply,
} from "../../src/types";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const stop of cleanup.splice(0).reverse()) await stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const message = (
  id = "message",
  patch: Partial<ChannelMessage> = {},
): ChannelMessage => ({
  id,
  conversationId: "room",
  senderId: "sender",
  text: "hello",
  group: false,
  mentioned: true,
  ...patch,
});
async function fixture(ports: Partial<ChannelRuntimePorts> = {}) {
  const directory = await mkdtemp(join(tmpdir(), "yomni-framework-parity-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "channels.json");
  const codec = {
    protect: async (text: string) => Buffer.from(text).toString("base64"),
    unprotect: async (text: string) => Buffer.from(text, "base64").toString(),
  };
  const store = new ChannelStore(path, codec);
  await store.initialize();
  const account = await store.save({
    id: "",
    kind: "telegram",
    name: "Framework",
    projectId: "native-project",
    enabled: true,
    selection: { profileId: "test", model: "test", reasoningEffort: "medium" },
    fields: {
      bot_token: "fixture-token",
      constraints: { send_rate_limit: null, typing_keepalive_interval: 0 },
    },
    responseMode: "stream",
    showThinking: true,
    showToolHints: true,
  });
  const replies: { message: ChannelMessage; reply: ChannelReply }[] = [];
  const adapters: {
    account: ChannelAccount;
    host: ChannelAdapterHost;
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    probe: ReturnType<typeof vi.fn>;
  }[] = [];
  const factory: ChannelAdapterFactory = (account, host) => {
    const start = vi.fn(async () => host.status("connected")),
      stop = vi.fn(async () => {}),
      probe = vi.fn(async () => {});
    adapters.push({ account, host, start, stop, probe });
    return {
      start,
      stop,
      probe,
      send: async (message, reply) => {
        replies.push({ message, reply });
      },
    };
  };
  const create = vi.fn<ChannelRuntimePorts["create"]>(
      async () => "native-session",
    ),
    start = vi.fn<ChannelRuntimePorts["start"]>(async () => ({
      runId: "native-run",
    })),
    stop = vi.fn<ChannelRuntimePorts["stop"]>(async () => {});
  const runtime = new ChannelRuntime(
    store,
    {
      projects: async () => [],
      options: async () => ({ models: [] }),
      create,
      start,
      stop,
      snapshot: async () => ({
        runId: "native-run",
        status: "completed",
        text: "Reply",
      }),
      respond: async () => {},
      ...ports,
    },
    Object.fromEntries(CHANNEL_KINDS.map((kind) => [kind, factory])) as Record<
      ChannelAccount["kind"],
      ChannelAdapterFactory
    >,
    new AbortController().signal,
  );
  cleanup.push(() => runtime.shutdown());
  await runtime.initialize();
  return {
    runtime,
    store,
    account,
    codec,
    path,
    adapters,
    replies,
    create,
    start,
    stop,
  };
}

describe("Octop framework parity", () => {
  // Reference: TestChannelManager start/stop/channel_ids/get/add/remove, TestAddChannelConfig.
  it("manages persisted native accounts and connection lifetimes", async () => {
    const f = await fixture();
    expect(f.runtime.statuses()[f.account.id].state).toBe("connected");
    expect(f.adapters[0].start).toHaveBeenCalledTimes(1);
    expect((await f.store.accounts()).map(({ id }) => id)).toEqual([
      f.account.id,
    ]);
    const second = await f.store.save({
      ...f.account,
      id: "",
      name: "Another account",
    });
    await f.runtime.connect(second);
    expect(f.runtime.statuses()[second.id].state).toBe("connected");
    await f.runtime.disconnect(second.id);
    await f.store.remove(second.id);
    expect(
      f.adapters.find(({ account }) => account.id === second.id)?.stop,
    ).toHaveBeenCalled();
    expect(
      (await f.store.accounts()).find(({ id }) => id === second.id),
    ).toBeUndefined();
    const reopened = new ChannelStore(f.path, f.codec);
    await reopened.initialize();
    expect((await reopened.accounts())[0].id).toBe(f.account.id);
    await f.runtime.shutdown();
    expect(f.adapters[0].stop).toHaveBeenCalled();
    expect(f.runtime.statuses()[f.account.id].state).toBe("disabled");
  });
  it("updates an existing native account without creating duplicate connections", async () => {
    const f = await fixture();
    const before = f.adapters[0];
    const saved = await f.store.save({
      ...f.account,
      name: "Updated",
      fields: { ...f.account.fields, http_proxy: "http://127.0.0.1:8123" },
    });
    await f.runtime.connect(saved);
    expect(saved.id).toBe(f.account.id);
    expect(await f.store.accounts()).toHaveLength(1);
    expect(before.stop).toHaveBeenCalled();
    expect(f.adapters.at(-1)?.account.name).toBe("Updated");
    await before.host.receive(message("stale"));
    await f.runtime.drain();
    expect(f.start).not.toHaveBeenCalled();
    await f.adapters.at(-1)!.host.receive(message("current"));
    await f.runtime.drain();
    expect(f.start).toHaveBeenCalledTimes(1);
  });
  // Reference: TestChannelManager.enqueue_and_process/enqueue_thread_safe/unknown queue.
  it("processes asynchronous ingress callbacks with explicit native project and message identity", async () => {
    const f = await fixture();
    await Promise.all([
      f.runtime.receive(f.account, message("one")),
      f.runtime.receive(f.account, message("two")),
    ]);
    await f.runtime.drain();
    expect(f.start).toHaveBeenCalledTimes(2);
    expect(f.start.mock.calls.map((call) => call[2])).toEqual([
      "hello",
      "hello",
    ]);
    expect(f.create).toHaveBeenCalledWith("native-project", expect.any(String));
    expect(
      f.start.mock.calls.every(
        (call) =>
          call[0].projectId === "native-project" &&
          call[1] === "native-session",
      ),
    ).toBe(true);
    expect(new Set(f.start.mock.calls.map((call) => call[4])).size).toBe(2);
    expect(f.replies.filter(({ reply }) => reply.final)).toHaveLength(2);
    expect((await f.store.routes())[0]).toMatchObject({
      accountId: f.account.id,
      projectId: "native-project",
      sessionId: "native-session",
    });
  });
  it("ignores unknown and disabled ingress instead of creating native sessions", async () => {
    const f = await fixture();
    await f.runtime.receive({ ...f.account, id: "missing" }, message());
    await f.runtime.receive(
      { ...f.account, enabled: false },
      message("disabled"),
    );
    await f.runtime.drain();
    expect(f.start).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
    expect(f.runtime.statuses()["missing"]).toBeUndefined();
  });
  // Reference: TestDictConfigAndProbe probe lifetime and required credentials.
  it("cleans isolated probes without registering them as live accounts", async () => {
    const f = await fixture();
    const count = f.adapters.length;
    await f.runtime.probe({ ...f.account, id: "unsaved-probe" });
    const probe = f.adapters[count];
    expect(probe.probe).toHaveBeenCalledTimes(1);
    expect(probe.start).not.toHaveBeenCalled();
    expect(probe.stop).toHaveBeenCalled();
    expect(f.runtime.statuses()["unsaved-probe"]).toBeUndefined();
    expect(await f.store.accounts()).toHaveLength(1);
  });
  it("rejects missing transport credentials before any probe request", async () => {
    const f = await fixture();
    const request = vi.fn(async () => {
      throw new Error("Unexpected network");
    });
    vi.stubGlobal("fetch", request);
    const ports = f.runtime.ports;
    const runtime = new ChannelRuntime(
      f.store,
      ports,
      { telegram: createTelegramAdapter } as Record<
        ChannelAccount["kind"],
        ChannelAdapterFactory
      >,
      new AbortController().signal,
    );
    cleanup.push(() => runtime.shutdown());
    await expect(runtime.probe({ ...f.account, fields: {} })).rejects.toThrow(
      /bot_token/,
    );
    await expect(
      f.store.save({ ...f.account, id: "", fields: {} }),
    ).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
  // Reference: ChannelConfig.from_dict ignores unknown; Yomni retains encrypted QR secrets but public snapshots use allowlists.
  it("keeps opaque account credentials encrypted and excludes unknown fields from public snapshots", async () => {
    const f = await fixture();
    const saved = await f.store.save({
      ...f.account,
      fields: { ...f.account.fields, opaque_sdk_token: "opaque-secret" },
    });
    expect((await f.store.accounts())[0].fields.opaque_sdk_token).toBe(
      "opaque-secret",
    );
    expect((await f.store.publicAccounts())[0].fields).not.toHaveProperty(
      "opaque_sdk_token",
    );
    expect(await readFile(f.path, "utf8")).not.toContain("opaque-secret");
    expect(saved.projectId).toBe("native-project");
  });
  // Reference: strip_ephemeral_push_meta; Yomni persists only an explicit route, never the transport reply envelope.
  it("never persists callback tokens or webhooks in durable native routes", async () => {
    const f = await fixture();
    const token = "reply-only-private-context";
    await f.runtime.receive(
      f.account,
      message("ephemeral", {
        threadId: "topic",
        metadata: {
          frame: { headers: { req_id: token } },
          context_token: token,
          webhook_url: "https://private.test/one-turn",
          response_url: "https://private.test/reply",
        },
      }),
    );
    await f.runtime.drain();
    const route = (await f.store.routes())[0];
    expect(route).toMatchObject({
      conversationId: "room",
      threadId: "topic",
      accountId: f.account.id,
    });
    const persisted = await readFile(f.path, "utf8");
    expect(persisted).not.toContain(token);
    expect(persisted).not.toContain("private.test");
    const reopened = new ChannelStore(f.path, f.codec);
    await reopened.initialize();
    expect(await reopened.routes()).toEqual([route]);
  });
  // Reference: InboundMessage text/has_media and utils text/media extraction operate on the native transport parser.
  it("normalizes mixed text and all four attachment kinds without mixing the buffers", () => {
    const parsed = parseWecomMessage({
      body: {
        msgid: "mixed",
        from: { userid: "user" },
        msgtype: "mixed",
        mixed: {
          msg_item: [
            { msgtype: "text", text: { content: "line 1" } },
            ...["image", "video", "voice", "file"].map((kind) => ({
              msgtype: kind,
              [kind]: {
                url: `https://cdn.test/${kind}`,
                file_name: `${kind}.bin`,
              },
            })),
            { msgtype: "text", text: { content: "line 2" } },
          ],
        },
      },
    })!;
    expect(parsed.text).toBe("line 1\nline 2");
    expect(parsed.senderId).toBe("user");
    expect(parsed.attachments?.map(({ kind }) => kind)).toEqual([
      "image",
      "video",
      "audio",
      "file",
    ]);
    expect(parsed.attachments?.map(({ url }) => url)).toEqual(
      ["image", "video", "voice", "file"].map(
        (kind) => `https://cdn.test/${kind}`,
      ),
    );
    const mediaOnly = parseWecomMessage({
      body: {
        msgid: "image",
        from: { userid: "user" },
        msgtype: "image",
        image: { url: "https://cdn.test/image" },
      },
    })!;
    expect(mediaOnly.text).toBe("");
    expect(mediaOnly.attachments).toHaveLength(1);
    const textOnly = parseWecomMessage({
      body: {
        msgid: "text",
        from: { userid: "user" },
        msgtype: "text",
        text: { content: "hello" },
      },
    })!;
    expect(textOnly.text).toBe("hello");
    expect(textOnly.attachments).toEqual([]);
  });
  // Reference: TestBlockToContentPart.test_http_url_passes_through and TestMediaPipelineIntegration URL resolution.
  it("materializes outbound HTTP media before a proactive native upload", async () => {
    const f = await fixture();
    const requests: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input, init?: RequestInit) => {
        const url = String(input);
        requests.push({ url, init });
        if (url === "https://cdn.test/native.png")
          return new Response("PNG-BYTES", {
            headers: { "content-type": "image/png" },
          });
        if (url.includes("tenant_access_token"))
          return Response.json({
            code: 0,
            tenant_access_token: "tenant",
            expire: 7200,
          });
        if (url.endsWith("/images"))
          return Response.json({ code: 0, data: { image_key: "uploaded" } });
        return Response.json({ code: 0, data: { message_id: "sent" } });
      }),
    );
    const adapter = createFeishuAdapter(
      {
        ...f.account,
        kind: "feishu",
        fields: { app_id: "app", app_secret: "secret" },
      },
      {
        signal: new AbortController().signal,
        status: vi.fn(),
        receive: vi.fn(async () => {}),
      },
    );
    cleanup.push(() => adapter.stop());
    await adapter.send(message("", { conversationId: "oc_target" }), {
      text: "",
      final: true,
      attachments: [
        {
          name: "native.png",
          kind: "image",
          mimeType: "image/png",
          url: "https://cdn.test/native.png",
        },
      ],
    });
    expect(
      requests.filter(({ url }) => url === "https://cdn.test/native.png"),
    ).toHaveLength(1);
    const form = requests.find(({ url }) => url.endsWith("/images"))!.init!
      .body as FormData;
    const image = form.get("image") as File;
    expect(await image.text()).toBe("PNG-BYTES");
    expect(image.type).toBe("image/png");
    const sent = JSON.parse(
      String(
        requests.find(({ url }) => url.includes("receive_id_type=chat_id"))!
          .init!.body,
      ),
    );
    expect(sent).toMatchObject({ receive_id: "oc_target", msg_type: "image" });
    expect(JSON.parse(sent.content)).toEqual({ image_key: "uploaded" });
  });
  // Reference: Harness token/reasoning/tool progress mapping; Yomni consumes owner-bound cumulative native snapshots.
  it("relays cumulative native text without duplicating complete snapshots", async () => {
    let calls = 0;
    const f = await fixture({
      snapshot: async () =>
        ++calls === 1
          ? { runId: "native-run", status: "running", text: "Hello" }
          : { runId: "native-run", status: "completed", text: "Hello world" },
    });
    await f.runtime.receive(f.account, message("text-stream"));
    await f.runtime.drain();
    expect(f.replies.map(({ reply }) => [reply.text, reply.final])).toEqual([
      ["Hello", false],
      ["Hello world", true],
    ]);
    expect(new Set(f.replies.map(({ reply }) => reply.key))).toEqual(
      new Set(["native-run"]),
    );
  });
  it("relays typed reasoning and tool progress through one stable native run", async () => {
    let calls = 0;
    const f = await fixture({
      snapshot: async () =>
        ++calls === 1
          ? {
              runId: "native-run",
              status: "running",
              text: "Hello",
              thinking: "Consider",
              toolHints: ["web_search"],
            }
          : {
              runId: "native-run",
              status: "completed",
              text: "Hello world",
              thinking: "Consider this",
              toolHints: ["calculator done"],
            },
    });
    await f.runtime.receive(f.account, message("stream"));
    await f.runtime.drain();
    const visible = f.replies.filter(({ reply }) => reply.text);
    expect(visible).toHaveLength(2);
    expect(visible[0].reply).toMatchObject({ key: "native-run", final: false });
    expect(visible[0].reply.text).toContain("Consider");
    expect(visible[0].reply.text).toContain("web_search");
    expect(visible[1].reply).toMatchObject({ key: "native-run", final: true });
    expect(visible[1].reply.text).toContain("Hello world");
    expect(visible[1].reply.text).toContain("calculator done");
    expect(visible[1].reply.text.match(/Hello/g)).toHaveLength(1);
  });
  it("ignores empty running buffers and host private state rather than emitting phantom content", async () => {
    let calls = 0;
    const f = await fixture({
      snapshot: async () =>
        ++calls === 1
          ? ({
              status: "running",
              text: "",
              node: "hidden-node",
              custom: { progress: 50 },
            } as any)
          : { status: "completed", text: "ready" },
    });
    await f.runtime.receive(f.account, message("empty-running"));
    await f.runtime.drain();
    expect(f.replies).toHaveLength(1);
    expect(f.replies[0].reply).toMatchObject({ text: "ready", final: true });
  });
});
