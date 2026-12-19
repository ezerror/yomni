// Behavioral cases adapted from octop-gateway 1.0.0 (MIT); see source-inventory.json.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChannelRuntime, type ChannelRuntimePorts } from "../../src/runtime";
import { ChannelStore } from "../../src/store";
import { downloadBytes } from "../../src/adapters/enterprise-common";
import {
  channelCatalog,
  normalizeFields,
  validateAccount,
} from "../../src/catalog";
import { constraintsFor, RateLimiter } from "../../src/channel-constraints";
import {
  CHANNEL_KINDS,
  type ChannelAccount,
  type ChannelAdapterFactory,
  type ChannelMessage,
  type ChannelReply,
} from "../../src/types";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const message = (
  id: string,
  patch: Partial<ChannelMessage> = {},
): ChannelMessage => ({
  id,
  conversationId: "room",
  senderId: "sender",
  senderName: "Member",
  text: "question",
  group: false,
  mentioned: false,
  ...patch,
});
async function fixture(
  kind: ChannelAccount["kind"] = "qq",
  fields: Record<string, unknown> = {},
  ports: Partial<ChannelRuntimePorts> = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "yomni-octop-parity-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const store = new ChannelStore(join(dir, "channels.json"), {
    protect: async (text) => Buffer.from(text).toString("base64"),
    unprotect: async (text) => Buffer.from(text, "base64").toString(),
  });
  await store.initialize();
  const account = await store.save({
    id: "",
    kind,
    name: "Parity",
    enabled: true,
    projectId: "default",
    selection: {
      profileId: "local",
      model: "model",
      reasoningEffort: "medium",
    },
    fields: {
      app_id: "bot",
      secret: "secret",
      bot_token: "token",
      bot_id: "bot",
      host: "127.0.0.1",
      token: "token",
      ...fields,
    },
    responseMode: "stream",
    showThinking: false,
    showToolHints: false,
  });
  const replies: ChannelReply[] = [];
  const typing = vi.fn(async () => {});
  const beginReply = vi.fn(async () => {});
  const stop = vi.fn(async () => {}),
    probe = vi.fn(async () => {});
  const factory: ChannelAdapterFactory = (_account, host) => ({
    start: async () => host.status("connected"),
    stop,
    probe,
    typing,
    beginReply,
    send: async (_message, reply) => {
      replies.push(reply);
    },
  });
  const start = vi.fn(async () => ({ runId: "run" }));
  const controller = new AbortController();
  const runtime = new ChannelRuntime(
    store,
    {
      projects: async () => [],
      options: async () => ({ models: [] }),
      create: async () => "session",
      start,
      snapshot: async () => ({
        runId: "run",
        status: "completed",
        text: "answer",
      }),
      stop: async () => {},
      respond: async () => {},
      ...ports,
    },
    Object.fromEntries(CHANNEL_KINDS.map((k) => [k, factory])) as Record<
      ChannelAccount["kind"],
      ChannelAdapterFactory
    >,
    controller.signal,
  );
  cleanups.push(async () => {
    controller.abort();
    await runtime.shutdown();
  });
  await runtime.initialize();
  return {
    runtime,
    store,
    account,
    replies,
    typing,
    beginReply,
    start,
    controller,
    stop,
    probe,
  };
}

describe("Octop runtime parity", () => {
  it("cleans each adapter once across disconnect and credential probes", async () => {
    const f = await fixture();
    await f.runtime.disconnect(f.account.id);
    expect(f.stop).toHaveBeenCalledTimes(1);
    expect(f.runtime.statuses()[f.account.id].state).toBe("disabled");
    await f.runtime.connect(f.account);
    expect(f.runtime.statuses()[f.account.id].state).toBe("connected");
    await f.runtime.probe(f.account);
    expect(f.probe).toHaveBeenCalledTimes(1);
    expect(f.stop).toHaveBeenCalledTimes(2);
  });
  it("keeps stable distinct account identities and excludes unknown private fields from public views", async () => {
    const f = await fixture();
    expect(f.account.id).toMatch(/^[a-f0-9-]{36}$/);
    const updated = await f.store.save({
      ...f.account,
      name: "Renamed",
      fields: { private_sdk_option: "backend only" },
    });
    expect(updated.id).toBe(f.account.id);
    const another = await f.store.save({ ...f.account, id: "", name: "Other" });
    expect(another.id).not.toBe(f.account.id);
    expect(JSON.stringify(await f.store.publicAccounts())).not.toContain(
      "backend only",
    );
  });
  it("validates configured credentials while allowing disabled drafts", async () => {
    const f = await fixture();
    for (const kind of CHANNEL_KINDS)
      expect(() =>
        validateAccount({ ...f.account, kind, fields: {} }),
      ).toThrow();
    expect(() =>
      validateAccount({ ...f.account, enabled: false, fields: {} }),
    ).not.toThrow();
  });
  it("starts the reply only after durable acceptance and never for a duplicate", async () => {
    const f = await fixture();
    await f.runtime.receive(f.account, message("unique"));
    await f.runtime.drain();
    await f.runtime.receive(f.account, message("unique"));
    await f.runtime.drain();
    expect(f.beginReply).toHaveBeenCalledTimes(1);
    expect(f.start).toHaveBeenCalledTimes(1);
    expect(f.beginReply.mock.invocationCallOrder[0]).toBeLessThan(
      f.start.mock.invocationCallOrder[0]!,
    );
  });
  it("resets pre-tool narration before forwarding the authoritative native answer", async () => {
    let calls = 0;
    const f = await fixture(
      "telegram",
      {},
      {
        snapshot: async () =>
          ++calls === 1
            ? { status: "running", text: "Let me search.\n\n" }
            : calls === 2
              ? {
                  status: "running",
                  text: "Let me search.\n\n",
                  toolHints: ["Search"],
                }
              : {
                  status: "completed",
                  text: "Final answer",
                  toolHints: ["Search"],
                },
      },
    );
    await f.runtime.receive(f.account, message("tool"));
    await f.runtime.drain();
    expect(
      f.replies.some(
        (reply) => reply.reset && !reply.final && reply.text === "",
      ),
    ).toBe(true);
    expect(f.replies.at(-1)).toMatchObject({
      text: "Final answer",
      final: true,
      reset: true,
    });
  });
  it("normalizes reference credential aliases without overriding explicit fields", () => {
    expect(
      normalizeFields("qq", { app_id: " qq ", client_secret: " alias " }),
    ).toMatchObject({ app_id: "qq", secret: "alias" });
    expect(
      normalizeFields("qq", { secret: "real", client_secret: "alias" }).secret,
    ).toBe("real");
    expect(
      normalizeFields("dingtalk", { app_key: "key", app_secret: "secret" }),
    ).toMatchObject({ client_id: "key", client_secret: "secret" });
    expect(normalizeFields("telegram", { token: "token" }).bot_token).toBe(
      "token",
    );
    expect(new Set(channelCatalog.map((c) => c.kind))).toEqual(
      new Set(CHANNEL_KINDS),
    );
  });
  it("rejects tokenless Weixin account arrays while preserving valid configured accounts", async () => {
    const f = await fixture("weixin");
    expect(
      normalizeFields("weixin", { token: " flat-token ", bot_uin: "wx" }),
    ).toMatchObject({ token: "flat-token", bot_uin: "wx" });
    expect(() =>
      validateAccount({
        ...f.account,
        fields: { accounts: [{ account_id: "no-token" }] },
      }),
    ).toThrow(/Bind|credential/i);
    const fields = normalizeFields("weixin", {
      accounts: [{ account_id: "bad" }, { account_id: "good", token: "token" }],
    });
    expect(fields.accounts).toEqual([{ account_id: "good", token: "token" }]);
    expect(() => validateAccount({ ...f.account, fields })).not.toThrow();
  });
  it("uses WeCom reply defaults and accepts explicit overrides", async () => {
    const f = await fixture("wecom");
    expect(constraintsFor(f.account)).toMatchObject({
      reply_timeout: 10,
      timeout_strategy: "placeholder",
      send_rate_limit: [2, 5],
      show_thinking: false,
    });
    expect(constraintsFor({ ...f.account, kind: "weixin" }).show_thinking).toBe(
      false,
    );
    expect(
      constraintsFor({
        ...f.account,
        fields: {
          constraints: { reply_timeout: 42, send_rate_limit: [3, 10] },
        },
      }),
    ).toMatchObject({ reply_timeout: 42, send_rate_limit: [3, 10] });
  });
  it("reserves one rate slot for the whole streamed reply", async () => {
    const acquire = vi.spyOn(RateLimiter.prototype, "acquire");
    let calls = 0;
    const f = await fixture(
      "wecom",
      {},
      {
        snapshot: async () => ({
          status: ++calls === 1 ? "running" : "completed",
          text: calls === 1 ? "partial" : "complete",
        }),
      },
    );
    await f.runtime.receive(f.account, message("stream"));
    await f.runtime.drain();
    expect(f.replies.map((r) => r.text)).toEqual(["partial", "complete"]);
    expect(acquire).toHaveBeenCalledTimes(1);
  });
  it("does not emit a timeout placeholder when the strategy is none", async () => {
    let release!: (value: { status: "completed"; text: string }) => void;
    const snapshot = vi.fn(
      () =>
        new Promise<{ status: "completed"; text: string }>((resolve) => {
          release = resolve;
        }),
    );
    const f = await fixture(
      "wecom",
      {
        constraints: {
          reply_timeout: 0.01,
          timeout_strategy: "none",
          placeholder_texts: ["Working"],
        },
      },
      { snapshot },
    );
    await f.runtime.receive(f.account, message("none"));
    await vi.waitFor(() => expect(snapshot).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(f.replies).toEqual([]);
    release({ status: "completed", text: "done" });
    await f.runtime.drain();
    expect(f.replies.map((r) => r.text)).toEqual(["done"]);
  });
  it("uses configured placeholder text for a failed native run", async () => {
    const acquire = vi.spyOn(RateLimiter.prototype, "acquire");
    const f = await fixture(
      "wecom",
      { constraints: { placeholder_texts: ["Custom failure"] } },
      { snapshot: async () => ({ status: "error", text: "" }) },
    );
    await f.runtime.receive(f.account, message("error"));
    await f.runtime.drain();
    expect(f.replies.at(-1)?.text).toBe("Custom failure");
    expect(acquire).toHaveBeenCalledTimes(1);
  });
  it.each(["mention_only", "none"])(
    "does not retain history under %s policy",
    async (policy) => {
      const f = await fixture("qq", {
        group_context:
          policy === "none" ? { history: "none" } : { visibility: policy },
      });
      await f.runtime.receive(
        f.account,
        message("passive", { text: "hidden", group: true }),
      );
      await f.runtime.receive(
        f.account,
        message("active", { group: true, mentioned: true }),
      );
      await f.runtime.drain();
      expect(f.start.mock.calls[0]?.[2]).toBe("question");
    },
  );
  it("requires explicit full visibility for always activation and applies per-group overrides", async () => {
    const f = await fixture("qq", {
      group_context: {
        activation: "always",
        visibility: "auto",
        groups: { room: { history: "none" } },
      },
    });
    await f.runtime.receive(f.account, message("ambient", { group: true }));
    expect(f.start).not.toHaveBeenCalled();
    await f.runtime.receive(
      f.account,
      message("mention", {
        text: "trigger only",
        group: true,
        mentioned: true,
      }),
    );
    await f.runtime.drain();
    expect(f.start.mock.calls[0]?.[2]).toBe("trigger only");
    const account = await f.store.save({
      ...f.account,
      fields: { group_context: { visibility: "all", activation: "always" } },
    });
    await f.runtime.connect(account);
    await f.runtime.receive(account, message("allowed", { group: true }));
    await f.runtime.drain();
    expect(f.start).toHaveBeenCalledTimes(2);
  });
  it("expires group context and clears it after a successful reply", async () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const f = await fixture("qq", {
      group_context: { history_ttl_seconds: 1 },
    });
    await f.runtime.receive(
      f.account,
      message("stale", { text: "expired", group: true }),
    );
    clock.mockReturnValue(now + 2000);
    await f.runtime.receive(
      f.account,
      message("active", { group: true, mentioned: true }),
    );
    await f.runtime.drain();
    expect(f.start.mock.calls[0]?.[2]).not.toContain("expired");
    await f.runtime.receive(
      f.account,
      message("next", { group: true, mentioned: true }),
    );
    await f.runtime.drain();
    expect(f.start.mock.calls[1]?.[2]).toBe("question");
  });
  it("shares recent context policy across platforms and preprocesses before activation", async () => {
    const f = await fixture("discord");
    await f.runtime.receive(
      f.account,
      message("old", { text: "background", group: true }),
    );
    await f.runtime.receive(
      f.account,
      message("new", { group: true, mentioned: true }),
    );
    await f.runtime.drain();
    expect(f.start.mock.calls[0]?.[2]).toContain("background");
  });
  it("downloads passive media while URLs are live and never fetches it again at activation", async () => {
    const request = vi.fn(
      async () =>
        new Response(new Uint8Array([9, 8]), {
          headers: { "content-type": "application/pdf" },
        }),
    );
    vi.stubGlobal("fetch", request);
    const f = await fixture();
    await f.runtime.receive(
      f.account,
      message("file", {
        text: "",
        group: true,
        attachments: [
          {
            name: "report.pdf",
            url: "https://fixture.test/report.pdf",
            kind: "file",
          },
        ],
      }),
    );
    expect(request).toHaveBeenCalledTimes(1);
    request.mockImplementation(async () => {
      throw new Error("URL expired");
    });
    await f.runtime.receive(
      f.account,
      message("trigger", { group: true, mentioned: true }),
    );
    await f.runtime.drain();
    expect(request).toHaveBeenCalledTimes(1);
    expect(f.start.mock.calls[0]?.[3][0].data).toEqual(new Uint8Array([9, 8]));
  });
  it("does not restore obsolete group history after reset interrupts a media download", async () => {
    let release!: (value: Response) => void;
    const request = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    vi.stubGlobal("fetch", request);
    const f = await fixture();
    const passive = f.runtime.receive(
      f.account,
      message("old-file", {
        text: "",
        group: true,
        attachments: [
          { name: "old.pdf", url: "https://fixture.test/old", kind: "file" },
        ],
      }),
    );
    await vi.waitFor(() => expect(request).toHaveBeenCalled());
    await f.runtime.receive(
      f.account,
      message("reset", { text: "/new", group: true, mentioned: true }),
    );
    release(new Response(new Uint8Array([1])));
    await passive;
    await f.runtime.receive(
      f.account,
      message("fresh", { group: true, mentioned: true }),
    );
    await f.runtime.drain();
    expect(f.start.mock.calls[0]?.[3]).toEqual([]);
  });
  it("keeps an accepted group message downloading media when the preceding reply clears history", async () => {
    let finishFirst!: (value: { status: "completed"; text: string }) => void;
    let finishDownload!: (value: Response) => void;
    const request = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          finishDownload = resolve;
        }),
    );
    vi.stubGlobal("fetch", request);
    let snapshots = 0;
    const snapshot = vi.fn(() =>
      ++snapshots === 1
        ? new Promise<{ status: "completed"; text: string }>((resolve) => {
            finishFirst = resolve;
          })
        : Promise.resolve({
            status: "completed" as const,
            text: "second answer",
          }),
    );
    const f = await fixture("qq", {}, { snapshot });
    await f.runtime.receive(
      f.account,
      message("first", { group: true, mentioned: true }),
    );
    await vi.waitFor(() => expect(snapshot).toHaveBeenCalled());
    const second = f.runtime.receive(
      f.account,
      message("second", {
        text: "next file",
        group: true,
        mentioned: true,
        attachments: [
          {
            name: "next.pdf",
            kind: "file",
            url: "https://fixture.test/next.pdf",
          },
        ],
      }),
    );
    await vi.waitFor(() => expect(request).toHaveBeenCalled());
    finishFirst({ status: "completed", text: "first answer" });
    await f.runtime.drain();
    finishDownload(new Response(new Uint8Array([4, 5])));
    await second;
    await f.runtime.drain();
    expect(f.start).toHaveBeenCalledTimes(2);
    expect(f.start.mock.calls[1]?.[2]).toBe("next file");
    expect(f.start.mock.calls[1]?.[3][0].data).toEqual(new Uint8Array([4, 5]));
  });
  it.each([false, true])(
    "keeps native thinking and tool buffers separate with display=%s",
    async (show) => {
      const f = await fixture(
        "telegram",
        {},
        {
          snapshot: async () => ({
            status: "completed",
            text: "<think>raw secret</think>answer",
            thinking: "reasoning",
            toolHints: ["Read file"],
          }),
        },
      );
      const account = await f.store.save({
        ...f.account,
        showThinking: show,
        showToolHints: show,
      });
      await f.runtime.connect(account);
      await f.runtime.receive(account, message("flags"));
      await f.runtime.drain();
      const text = f.replies.at(-1)?.text!;
      expect(text).toContain("answer");
      expect(text).not.toContain("raw secret");
      expect(text.includes("reasoning")).toBe(show);
      expect(text.includes("Read file")).toBe(show);
    },
  );
  it("prefers inbound bytes over URLs and forwards all native output media", async () => {
    const acquire = vi.spyOn(RateLimiter.prototype, "acquire");
    const request = vi.fn(async () => {
      throw new Error("must not download");
    });
    vi.stubGlobal("fetch", request);
    const output = ["image", "audio", "video", "file"].map((kind) => ({
      name: kind,
      kind: kind as "image",
      data: new Uint8Array([1]),
    }));
    const f = await fixture(
      "telegram",
      {},
      {
        snapshot: async () => ({
          status: "completed",
          text: "done",
          attachments: output,
        }),
      },
    );
    await f.runtime.receive(
      f.account,
      message("media", {
        attachments: [
          {
            name: "source",
            data: new Uint8Array([3]),
            url: "https://fixture.test",
          },
        ],
      }),
    );
    await f.runtime.drain();
    expect(request).not.toHaveBeenCalled();
    expect(f.start.mock.calls[0]?.[3][0].data).toEqual(new Uint8Array([3]));
    expect(f.replies.at(-1)?.attachments).toEqual(output);
    expect(acquire).toHaveBeenCalledTimes(1);
  });
  it("does not acquire a quota when the channel has no send limiter", async () => {
    const acquire = vi.spyOn(RateLimiter.prototype, "acquire");
    const f = await fixture("discord");
    await f.runtime.receive(f.account, message("no-quota"));
    await f.runtime.drain();
    expect(f.replies.at(-1)?.text).toBe("answer");
    expect(acquire).not.toHaveBeenCalled();
  });
  it.each([
    ["<think>hidden</think>answer", "answer"],
    ["<think>unclosed hidden", "Done."],
  ])(
    "strips raw closed and unclosed reasoning blocks from native output (%#)",
    async (text, expected) => {
      const f = await fixture(
        "telegram",
        {},
        { snapshot: async () => ({ status: "completed", text }) },
      );
      await f.runtime.receive(f.account, message("reasoning"));
      await f.runtime.drain();
      expect(f.replies.at(-1)?.text).toBe(expected);
    },
  );
  it("preserves every native message in a serial session without lossy debounce", async () => {
    let release!: (value: { status: "completed"; text: string }) => void;
    let calls = 0;
    const snapshot = vi.fn(() =>
      ++calls === 1
        ? new Promise<{ status: "completed"; text: string }>((resolve) => {
            release = resolve;
          })
        : Promise.resolve({ status: "completed" as const, text: "second" }),
    );
    const f = await fixture("telegram", {}, { snapshot });
    await f.runtime.receive(f.account, message("one", { text: "first" }));
    await vi.waitFor(() => expect(snapshot).toHaveBeenCalled());
    await f.runtime.receive(f.account, message("two", { text: "second" }));
    expect(f.start).toHaveBeenCalledTimes(1);
    release({ status: "completed", text: "first" });
    await f.runtime.drain();
    expect(f.start.mock.calls.map((call) => call[2])).toEqual([
      "first",
      "second",
    ]);
    expect(await f.store.routes()).toHaveLength(1);
  });
  it("retains passive file-only group messages until the next mention", async () => {
    const f = await fixture();
    await f.runtime.receive(
      f.account,
      message("passive", {
        text: "",
        group: true,
        attachments: [
          { name: "report.pdf", kind: "file", data: new Uint8Array([1, 2, 3]) },
        ],
      }),
    );
    expect(f.start).not.toHaveBeenCalled();
    await f.runtime.receive(
      f.account,
      message("trigger", { group: true, mentioned: true }),
    );
    await f.runtime.drain();
    expect(f.start.mock.calls[0]?.[3]).toMatchObject([
      { name: "report.pdf", data: new Uint8Array([1, 2, 3]) },
    ]);
  });
  it("includes platform recent history and its media in the triggered native input", async () => {
    const f = await fixture();
    await f.runtime.receive(
      f.account,
      message("trigger", {
        group: true,
        mentioned: true,
        metadata: {
          group_context: [
            message("old", {
              text: "earlier detail",
              group: true,
              attachments: [
                {
                  name: "history.pdf",
                  kind: "file",
                  data: new Uint8Array([4]),
                },
              ],
            }),
          ],
        },
      }),
    );
    await f.runtime.drain();
    expect(f.start.mock.calls[0]?.[2]).toContain("earlier detail");
    expect(f.start.mock.calls[0]?.[3]).toMatchObject([{ name: "history.pdf" }]);
  });
  it("emits the configured first-token placeholder while the native snapshot is pending", async () => {
    let release!: (value: {
      runId: string;
      status: "completed";
      text: string;
    }) => void;
    const snapshot = vi.fn(
      () =>
        new Promise<{ runId: string; status: "completed"; text: string }>(
          (resolve) => {
            release = resolve;
          },
        ),
    );
    const f = await fixture(
      "wecom",
      {
        constraints: {
          reply_timeout: 0.05,
          timeout_strategy: "placeholder",
          placeholder_texts: ["Working"],
        },
      },
      { snapshot },
    );
    await f.runtime.receive(f.account, message("slow"));
    await vi.waitFor(() => expect(snapshot).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 100));
    const hadPlaceholder = f.replies.some(
      (r) => r.text === "Working" && !r.final,
    );
    release({ runId: "run", status: "completed", text: "answer" });
    await f.runtime.drain();
    expect(hadPlaceholder).toBe(true);
    expect(f.replies.at(-1)?.text).toBe("answer");
  });
  it("runs typing keepalive only while the native operation is active", async () => {
    let release!: (value: { status: "completed"; text: string }) => void;
    const snapshot = vi.fn(
      () =>
        new Promise<{ status: "completed"; text: string }>((resolve) => {
          release = resolve;
        }),
    );
    const f = await fixture(
      "qq",
      { constraints: { typing_keepalive_interval: 0.02 } },
      { snapshot },
    );
    await f.runtime.receive(f.account, message("typing"));
    await vi.waitFor(() => expect(snapshot).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 75));
    const calls = f.typing.mock.calls.length;
    release({ status: "completed", text: "answer" });
    await f.runtime.drain();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toBeGreaterThan(1);
    expect(f.typing).toHaveBeenCalledTimes(calls);
  });
  it("enforces a platform download budget before reading an oversized declared body", async () => {
    const cancel = vi.fn();
    const response = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(8));
        },
        cancel,
      }),
      { headers: { "content-length": "8" } },
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response),
    );
    await expect(
      downloadBytes(
        "https://fixture.test",
        new AbortController().signal,
        undefined,
        {},
        4,
      ),
    ).rejects.toThrow(/limit/i);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
