import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { ChannelStore, messageKey, routeKey } from "../src/store";
import { ChannelRuntime, type ChannelRuntimePorts } from "../src/runtime";
import {
  CHANNEL_KINDS,
  type ChannelAccount,
  type ChannelAdapterFactory,
  type ChannelAdapterHost,
  type ChannelKind,
  type ChannelMessage,
  type ChannelReply,
} from "../src/types";
const directories: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});
const key = randomBytes(32);
const crypto = {
  async protect(value: string) {
    const iv = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", key, iv);
    const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
  },
  async unprotect(value: string) {
    const bytes = Buffer.from(value, "base64"),
      cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([
      cipher.update(bytes.subarray(28)),
      cipher.final(),
    ]).toString("utf8");
  },
};
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "yomni-channel-core-"));
  directories.push(directory);
  const path = join(directory, "channels.json"),
    store = new ChannelStore(path, crypto);
  await store.initialize();
  const account = await store.save({
    id: "",
    kind: "telegram",
    name: "Support",
    enabled: true,
    projectId: "default",
    fields: { bot_token: "secret-token-for-test" },
    selection: { profileId: "test", model: "test", reasoningEffort: "medium" },
    responseMode: "stream",
    showThinking: false,
    showToolHints: false,
  });
  return { directory, path, store, account };
}
const message = (
  id: string,
  patch: Partial<ChannelMessage> = {},
): ChannelMessage => ({
  id,
  conversationId: "room",
  senderId: "alice",
  text: "Hello",
  group: false,
  mentioned: false,
  ...patch,
});
const ports = (
  patch: Partial<ChannelRuntimePorts> = {},
): ChannelRuntimePorts => ({
  projects: async () => [],
  options: async () => ({ models: [] }),
  create: async () => "session",
  start: async () => ({ runId: "run" }),
  snapshot: async () => ({ status: "completed", runId: "run", text: "Reply" }),
  stop: async () => {},
  respond: async () => {},
  ...patch,
});
async function runtimeFixture(patch: Partial<ChannelRuntimePorts> = {}) {
  const fixtureValue = await fixture();
  const replies: { message: ChannelMessage; reply: ChannelReply }[] = [];
  const factory: ChannelAdapterFactory = (_account, host) => ({
    start: async () => {
      host.status("connected");
    },
    stop: async () => {},
    probe: async () => {},
    send: async (message, reply) => {
      replies.push({ message, reply });
    },
  });
  const controller = new AbortController();
  const runtime = new ChannelRuntime(
    fixtureValue.store,
    ports(patch),
    Object.fromEntries(CHANNEL_KINDS.map((kind) => [kind, factory])) as Record<
      ChannelKind,
      ChannelAdapterFactory
    >,
    controller.signal,
  );
  await runtime.initialize();
  return { ...fixtureValue, runtime, replies, controller };
}
it("suppresses repeated adapter status notifications without losing transitions or report times", async () => {
  const { store, account } = await fixture();
  const changed = vi.fn();
  const now = vi.spyOn(Date, "now").mockReturnValue(1000);
  let adapterHost!: ChannelAdapterHost;
  const factory: ChannelAdapterFactory = (_account, host) => {
    adapterHost = host;
    return {
      start: async () => host.status("connected"),
      stop: async () => {},
      probe: async () => {},
      send: async () => {},
    };
  };
  const controller = new AbortController();
  const runtime = new ChannelRuntime(
    store,
    ports(),
    Object.fromEntries(CHANNEL_KINDS.map((kind) => [kind, factory])) as Record<
      ChannelKind,
      ChannelAdapterFactory
    >,
    controller.signal,
    changed,
  );
  try {
    await runtime.initialize();
    expect(runtime.statuses()[account.id]?.state).toBe("connected");
    changed.mockClear();

    now.mockReturnValue(2000);
    adapterHost.status("connected");
    adapterHost.status("connected");
    expect(changed).not.toHaveBeenCalled();
    expect(runtime.statuses()[account.id]).toEqual({
      state: "connected",
      reason: undefined,
      updatedAt: 2000,
    });

    now.mockReturnValue(3000);
    adapterHost.status("error", "connection_failed");
    expect(changed).toHaveBeenCalledTimes(1);
    expect(runtime.statuses()[account.id]?.reason).toBe("connection");

    now.mockReturnValue(4000);
    adapterHost.status("error", "connection_failed");
    adapterHost.status("error", "authorization_expired");
    expect(changed).toHaveBeenCalledTimes(1);
    expect(runtime.statuses()[account.id]?.updatedAt).toBe(4000);

    // A change to the displayed reason is observable even if state stays error.
    adapterHost.status("error");
    expect(changed).toHaveBeenCalledTimes(2);
    expect(runtime.statuses()[account.id]?.reason).toBeUndefined();
    adapterHost.status("connected");
    expect(changed).toHaveBeenCalledTimes(3);
    expect(runtime.statuses()[account.id]?.state).toBe("connected");

    await runtime.disconnect(account.id);
    expect(changed).toHaveBeenCalledTimes(4);
    expect(runtime.statuses()[account.id]?.state).toBe("disabled");
    await runtime.disconnect(account.id);
    expect(changed).toHaveBeenCalledTimes(4);
  } finally {
    controller.abort();
    await runtime.shutdown();
  }
});

describe("durable channel state", () => {
  it("allocates a fresh route after its project or executor changes", async () => {
    const { store, account } = await fixture();
    await store.saveRoute({
      key: "route",
      accountId: account.id,
      conversationId: "room",
      projectId: "default",
      sessionId: "previous",
      updatedAt: Date.now(),
    });
    await store.save({
      ...account,
      executor: { source: "agents", id: "research" },
    });
    expect(await store.routes()).toEqual([]);
  });
  it("encrypts credentials and preserves an omitted saved secret without exposing it in frontend snapshots", async () => {
    const { store, path, account } = await fixture();
    expect(await readFile(path, "utf8")).not.toContain("secret-token-for-test");
    const exposed = (await store.publicAccounts())[0]!;
    expect(exposed.fields).not.toHaveProperty("bot_token");
    expect(exposed.secretKeys).toEqual(["bot_token"]);
    await store.save({
      ...account,
      fields: { bot_token: "", http_proxy: "http://localhost:8080" },
    });
    const restarted = new ChannelStore(path, crypto);
    await restarted.initialize();
    expect((await restarted.accounts())[0]!.fields.bot_token).toBe(
      "secret-token-for-test",
    );
  });
  it("scopes duplicate delivery to account, room and thread and retains claimed messages after restart", async () => {
    const { store, path } = await fixture();
    const first = message("same-id", { threadId: "one" });
    expect(await store.claim(messageKey("a", first))).toBe(true);
    expect(await store.claim(messageKey("a", first))).toBe(false);
    expect(await store.claim(messageKey("b", first))).toBe(true);
    expect(
      await store.claim(messageKey("a", { ...first, threadId: "two" })),
    ).toBe(true);
    const restarted = new ChannelStore(path, crypto);
    await restarted.initialize();
    expect(await restarted.claim(messageKey("a", first))).toBe(false);
    expect(routeKey("a", first)).not.toBe(
      routeKey("a", { ...first, threadId: "two" }),
    );
  });
});
describe("message lifecycle", () => {
  it.each(["/new", "/reset"])(
    "%s replaces an unavailable conversation even when exact-run stopping is rejected",
    async (command) => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const stopped: unknown[][] = [],
        started: string[] = [];
      const { runtime, store, account, replies } = await runtimeFixture({
        create: async () => "new-session",
        start: async (_account, session) => {
          started.push(session);
          return { runId: "run" };
        },
        stop: async (...args) => {
          stopped.push(args);
          throw new Error("Conversation unavailable in this project");
        },
      });
      const oldMessage = message("old");
      await store.saveRoute({
        key: routeKey(account.id, oldMessage),
        accountId: account.id,
        conversationId: oldMessage.conversationId,
        projectId: "default",
        sessionId: "deleted-session",
        activeRunId: "old-run",
        updatedAt: Date.now(),
      });
      const other = {
        key: "other-route",
        accountId: account.id,
        conversationId: "other-room",
        projectId: "default",
        sessionId: "other-session",
        updatedAt: Date.now(),
      };
      await store.saveRoute(other);
      await runtime.receive(account, message("reset", { text: command }));
      expect(stopped).toEqual([["default", "deleted-session", "old-run"]]);
      expect(await store.routes()).toEqual([other]);
      expect(replies.at(-1)?.reply.text).toBe(
        "The next message will start a new conversation.",
      );
      await runtime.receive(account, message("next"));
      await runtime.drain();
      expect(started).toEqual(["new-session"]);
      expect(
        (await store.routes()).find((route) => route.conversationId === "room")
          ?.sessionId,
      ).toBe("new-session");
      expect(
        (await store.routes()).find((route) => route.key === other.key),
      ).toEqual(other);
      await runtime.shutdown();
    },
  );
  it("reset recovers a conversation whose first dispatch failed before a run receipt existed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let created = 0;
    const started: string[] = [],
      stopped: unknown[][] = [];
    const { runtime, store, account } = await runtimeFixture({
      create: async () => `session-${++created}`,
      start: async (_account, session) => {
        started.push(session);
        if (started.length === 1)
          throw new Error("Model unavailable before dispatch");
        return { runId: "run" };
      },
      stop: async (...args) => {
        stopped.push(args);
        throw new Error(
          "No submitted run belongs to this plugin and conversation",
        );
      },
    });
    await runtime.receive(account, message("first"));
    await runtime.drain();
    expect((await store.routes())[0]?.sessionId).toBe("session-1");
    await runtime.receive(account, message("reset", { text: "/reset" }));
    expect(await store.routes()).toEqual([]);
    expect(stopped).toEqual([["default", "session-1", undefined]]);
    await runtime.receive(account, message("second"));
    await runtime.drain();
    expect(started).toEqual(["session-1", "session-2"]);
    expect((await store.routes())[0]?.sessionId).toBe("session-2");
    await runtime.shutdown();
  });
  it("keeps initialization and other accounts available when one project scope is revoked", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { store, account } = await fixture();
    const second = await store.save({
      ...account,
      id: "",
      name: "Other",
      projectId: "other",
    });
    const controller = new AbortController(),
      connected: string[] = [];
    const factory: ChannelAdapterFactory = (item, host) => ({
      start: async () => {
        connected.push(item.id);
        host.status("connected");
      },
      stop: async () => {},
      probe: async () => {},
      send: async () => {},
    });
    const runtime = new ChannelRuntime(
      store,
      ports({
        projectSignal: (projectId) => {
          if (projectId === "default") throw new Error("PLUGIN_DISABLED");
          return controller.signal;
        },
      }),
      Object.fromEntries(
        CHANNEL_KINDS.map((kind) => [kind, factory]),
      ) as Record<ChannelKind, ChannelAdapterFactory>,
      controller.signal,
    );
    await expect(runtime.initialize()).resolves.toBeUndefined();
    expect(runtime.statuses()[account.id]?.state).toBe("error");
    expect(runtime.statuses()[second.id]?.state).toBe("connected");
    expect(connected).toEqual([second.id]);
    expect((await store.accounts()).map((item) => item.id)).toEqual([
      account.id,
      second.id,
    ]);
    await runtime.shutdown();
  });
  it("discards a delivery whose adapter was replaced while conversation creation was pending", async () => {
    let entered!: () => void,
      release!: () => void,
      starts = 0;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { runtime, account, store } = await runtimeFixture({
      create: async () => {
        entered();
        await gate;
        return "orphan";
      },
      start: async () => {
        starts++;
        return { runId: "run" };
      },
    });
    await runtime.receive(account, message("delayed"));
    await started;
    await runtime.connect({ ...account, name: "Reconfigured" });
    release();
    await runtime.drain();
    expect(starts).toBe(0);
    expect(await store.routes()).toEqual([]);
    await runtime.shutdown();
  });
  it("stops the exact run receipt if stop arrives before dispatch returns", async () => {
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stopped: (string | undefined)[] = [];
    const { runtime, account, replies } = await runtimeFixture({
      start: async () => {
        entered();
        await gate;
        return { runId: "delayed-run" };
      },
      stop: async (_project, _session, run) => {
        stopped.push(run);
      },
    });
    await runtime.receive(account, message("start"));
    await started;
    await runtime.receive(account, message("stop", { text: "/stop" }));
    release();
    await runtime.drain();
    expect(stopped).toContain("delayed-run");
    expect(replies.some((item) => item.reply.text === "Reply")).toBe(false);
    await runtime.shutdown();
  });
  it("waits for a group mention and includes only configured recent QQ context", async () => {
    const prompts: string[] = [];
    const { runtime, account } = await runtimeFixture({
      start: async (_account, _session, text) => {
        prompts.push(text);
        return { runId: "run" };
      },
    });
    await runtime.receive(
      account,
      message("unmentioned", { group: true, mentioned: false }),
    );
    await runtime.drain();
    expect(prompts).toEqual([]);
    const qq = {
      ...account,
      kind: "qq" as const,
      fields: { group_context: { history_limit: 1, clear_after_reply: true } },
    };
    await runtime.receive(
      qq,
      message("context-one", {
        group: true,
        text: "old",
        senderName: "Taylor",
      }),
    );
    await runtime.receive(
      qq,
      message("context-two", {
        group: true,
        text: "recent",
        senderName: "Jordan",
      }),
    );
    await runtime.receive(
      qq,
      message("mention", {
        group: true,
        mentioned: true,
        text: "Please reply",
      }),
    );
    await runtime.drain();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Jordan: recent");
    expect(prompts[0]).not.toContain("Taylor: old");
    await runtime.shutdown();
  });
  it("serializes a thread and reuses its durable Yomni conversation while allowing independent threads", async () => {
    const starts: string[] = [],
      sessions: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { runtime, account, store } = await runtimeFixture({
      create: async (_project, title) => {
        const session = `session-${sessions.length}`;
        sessions.push(session);
        return session;
      },
      start: async (_account, session, text) => {
        starts.push(`${session}:${text}`);
        if (text === "first") await gate;
        return { runId: "run" };
      },
    });
    await runtime.receive(
      account,
      message("one", { text: "first", threadId: "one" }),
    );
    await runtime.receive(
      account,
      message("two", { text: "second", threadId: "one" }),
    );
    await runtime.receive(
      account,
      message("three", { text: "other", threadId: "two" }),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(starts.map((item) => item.split(":")[1])).toEqual([
      "first",
      "other",
    ]);
    release();
    await runtime.drain();
    expect(starts.at(-1)).toBe("session-0:second");
    expect(await store.routes()).toHaveLength(2);
    await runtime.shutdown();
  });
  it("does not dispatch the same platform delivery twice", async () => {
    let starts = 0;
    const { runtime, account, replies } = await runtimeFixture({
      start: async () => {
        starts++;
        return { runId: "run" };
      },
    });
    await runtime.receive(account, message("one"));
    await runtime.receive(account, message("one"));
    await runtime.drain();
    expect(starts).toBe(1);
    expect(replies.filter((item) => item.reply.final)).toHaveLength(1);
    await runtime.shutdown();
  });
  it("limits a relayed approval to the initiating sender and exact run", async () => {
    const responses: unknown[] = [];
    let completed = false;
    const { runtime, account, replies } = await runtimeFixture({
      snapshot: async () => ({
        runId: "run",
        status: completed ? "completed" : "running",
        text: completed ? "Approved" : "",
        interactions: completed
          ? []
          : [{ id: "approval-id", kind: "approval", title: "Write the file?" }],
      }),
      respond: async (...args) => {
        responses.push(args);
        completed = true;
      },
    });
    await runtime.receive(account, message("one"));
    for (
      let i = 0;
      i < 20 && !replies.some((item) => item.reply.text.includes("/approve"));
      i++
    )
      await new Promise((resolve) => setTimeout(resolve, 10));
    const code = replies
      .find((item) => item.reply.text.includes("/approve"))!
      .reply.text.match(/\/approve (\w+)/)![1];
    await runtime.receive(
      account,
      message("two", { senderId: "bob", text: `/approve ${code}` }),
    );
    expect(responses).toHaveLength(0);
    await runtime.receive(
      account,
      message("three", { text: `/approve ${code}` }),
    );
    await runtime.drain();
    expect(responses).toEqual([
      ["default", "session", "approval-id", true, "run"],
    ]);
    await runtime.shutdown();
  });
});
describe("onboarding lifecycle", () => {
  it("keeps the replacement flow when an old setup request resolves late", async () => {
    const { store, account } = await fixture();
    let release!: () => void,
      count = 0;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const factory: ChannelAdapterFactory = () => ({
      start: async () => {},
      stop: async () => {},
      probe: async () => {},
      send: async () => {},
      setup: async (request) => {
        if (request.action === "begin") {
          const current = ++count;
          if (current === 1) await gate;
          return { status: "pending", token: String(current) };
        }
        return { status: "success", fields: { token: "new-token" } };
      },
    });
    const controller = new AbortController();
    const runtime = new ChannelRuntime(
      store,
      ports(),
      Object.fromEntries(
        CHANNEL_KINDS.map((kind) => [kind, factory]),
      ) as Record<ChannelKind, ChannelAdapterFactory>,
      controller.signal,
    );
    const old = runtime.setup(account, { action: "begin" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await runtime.setup(account, { action: "begin" })).toMatchObject({
      token: "2",
    });
    release();
    expect(await old).toEqual({ status: "cancelled" });
    expect(
      await runtime.setup(account, { action: "poll", token: "2" }),
    ).toMatchObject({ status: "success" });
    await runtime.shutdown();
  });
});
