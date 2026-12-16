import { afterEach, expect, it, vi } from "vitest";
import type { ModelRequest } from "@yomni/contracts";
import type { ThreadBinding } from "../src/adapter";
import type { AgentRpc, RpcMessage } from "../src/transport/stdio-rpc";
import { CodexRuntime } from "../src/protocols/codex-runtime";

const parent = { threadId: "main", turnId: "current" };
const delta: RpcMessage = { method: "item/agentMessage/delta", params: { ...parent, delta: "current" } };
const finish: RpcMessage = { method: "turn/completed", params: {
  threadId: "main", turn: { id: "current", status: "completed" },
} };
const helper = (id: string) => ({ type: "subAgentActivity", kind: "started", id: "spawn-" + id, agentThreadId: id });
type Send = (message: RpcMessage, bytes?: number) => void;

function run(options: {
  resume?: boolean;
  history?: number;
  beforeThread?: (send: Send) => void | Promise<void>;
  beforeReceipt?: (send: Send) => void;
  onInterrupt?: (send: Send, target: typeof parent) => void | Promise<void>;
} = {}) {
  const controller = new AbortController();
  const events: ThreadBinding[] = [];
  const calls: string[] = [];
  const targets: (typeof parent)[] = [];
  let receive: Send | undefined;
  const send: Send = (event, bytes) => receive?.(event, bytes);
  const close = vi.fn();
  const approve = vi.fn(async () => false);
  const reject = vi.fn();
  const rpc: AgentRpc = {
    reply: vi.fn(), notify: vi.fn(), reject, close,
    subscribe(listener) {
      receive = listener;
      return () => { receive = undefined; };
    },
    async request<T>(method: string, payload?: unknown) {
      calls.push(method);
      if (method === "thread/start" || method === "thread/resume") {
        await options.beforeThread?.(send);
        const items = Array.from({ length: options.history ?? 0 }, (_, i) => helper("old-" + i));
        return { thread: { id: "main", turns: [{ id: "previous", status: "completed", items }] } } as T;
      }
      if (method === "turn/start") {
        options.beforeReceipt?.(send);
        send(delta);
        return { turn: { id: "current" } } as T;
      }
      if (method === "turn/interrupt") {
        targets.push(payload as typeof parent);
        await options.onInterrupt?.(send, payload as typeof parent);
        return {} as T;
      }
      throw new Error("Unexpected request " + method);
    },
  };
  const runtime = new CodexRuntime({
    connect: async () => rpc, approve,
    load: async () => options.resume ? {
      threadId: "main", lastMessageId: "previous", lastTurnId: "previous", requireSameThread: true,
    } : undefined,
    save: async (_, binding) => { events.push(binding); },
  }, { profileId: "local", model: "test", reasoningEffort: "none" });
  const iterator = runtime.run({
    sessionId: "session" as ModelRequest["sessionId"], runId: "run" as ModelRequest["runId"],
    tools: [], signal: controller.signal,
    messages: (options.resume ? ["previous", "current"] : ["current"])
      .map(id => ({ id, role: "user", content: id, createdAt: "" })),
  })[Symbol.asyncIterator]();
  const first = iterator.next();
  async function complete() {
    const output = [];
    send(finish);
    for (let next = await first; !next.done; next = await iterator.next()) output.push(next.value);
    return output;
  }
  return { first, send, iterator, complete, calls, targets, close, reject, events, approve, controller };
}
afterEach(() => { vi.useRealTimers(); });

it.each(["return", "throw", "stop"] as const)(
  "interrupts an unfinished turn once on consumer %s and keeps a peer independent despite a refusal", async kind => {
    vi.useFakeTimers();
    const interrupted = run({ onInterrupt: () => { throw new Error("refused"); } });
    const peer = run();
    await Promise.all([interrupted.first, peer.first]);
    if (kind === "return") await interrupted.iterator.return!();
    else if (kind === "throw") await expect(interrupted.iterator.throw!(new Error("renderer left"))).rejects.toThrow("renderer left");
    else {
      interrupted.controller.abort();
      await expect(interrupted.iterator.next()).rejects.toThrow();
    }
    interrupted.controller.abort();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(interrupted.targets).toEqual([parent]);
    expect(interrupted.close).toHaveBeenCalledOnce();
    expect(interrupted.events.at(-1)).toMatchObject({ pending: true, pendingTurnId: "current" });
    expect(peer.targets).toEqual([]);
    expect(peer.close).not.toHaveBeenCalled();
    expect(await peer.complete()).toContainEqual({ type: "completed" });
    expect(peer.events.at(-1)?.lastTurnId).toBe("current");
  },
);

it.each(["abort", "return"] as const)("interrupts a live helper announced during parent %s exactly once", async kind => {
  const f = run({
    onInterrupt(send, target) {
      if (target.threadId !== "main") return;
      send({ method: "item/started", params: { ...parent, item: helper("new") } });
      const start = { method: "turn/started", params: { threadId: "new", turn: { id: "task" } } };
      send(start);
      send(start);
      send({ method: "turn/started", params: { threadId: "other", turn: { id: "foreign" } } });
      send({ id: 11, method: "item/fileChange/requestApproval", params: { threadId: "new", turnId: "task", itemId: "change" } });
    },
  });
  await f.first;
  if (kind === "abort") {
    f.controller.abort();
    await expect(f.iterator.next()).rejects.toThrow();
  } else await f.iterator.return!();
  expect(f.targets).toEqual([parent, { threadId: "new", turnId: "task" }]);
  expect(f.approve).not.toHaveBeenCalled();
  expect(f.reject).toHaveBeenCalledWith(11, expect.any(String));
  expect(f.events.at(-1)?.pending).toBe(true);
});

it.each([50, 500])("sends no cleanup requests to %d historical helpers on resume", async history => {
  const f = run({ resume: true, history });
  await f.first;
  f.controller.abort();
  await expect(f.iterator.next()).rejects.toThrow();
  expect(f.calls).toEqual(["thread/resume", "turn/start", "turn/interrupt"]);
  expect(f.targets).toEqual([parent]);
});

it.each(["return", "abort"])("does not interrupt a completed turn queued before consumer %s", async kind => {
  const f = run();
  await f.first;
  f.send(finish);
  if (kind === "abort") f.controller.abort();
  await f.iterator.return!();
  expect(f.targets).toEqual([]);
  expect(f.events.at(-1)?.pending).toBe(true);
});

it.each(["new", "resume"] as const)("holds the early title through a slow %s reply without leaking other titles", async kind => {
  vi.useFakeTimers();
  const release = Promise.withResolvers<void>();
  const seen = Promise.withResolvers<void>();
  const f = run({
    resume: kind === "resume",
    beforeThread: async send => {
      send({ method: "thread/started", params: { thread: { id: "main" } } });
      for (const id of ["other", "main"])
        send({ method: "thread/name/updated", params: { threadId: id, threadName: id + "-title" } });
      seen.resolve();
      await release.promise;
    },
  });
  await seen.promise;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.calls).toHaveLength(1);
  expect(f.events).toEqual([]);
  release.resolve();
  await f.first;
  const output = await f.complete();
  expect(output.filter(event => event.type === "session-title")).toEqual([{ type: "session-title", title: "main-title" }]);
  expect(output.at(-1)?.type).toBe("completed");
});

it.each(["new", "resume"] as const)("rejects an over-limit %s open before writing a pending receipt or starting a turn", async kind => {
  const old = run({
    resume: kind === "resume",
    beforeThread: send => {
      send({ method: "thread/started", params: { thread: { id: "main" } } });
      send({ method: "item/started", params: { threadId: "stray" } }, 128 * 1024 * 1024 + 1);
    },
  });
  await expect(old.first).rejects.toThrow(/backlog/);
  expect(old.calls).toEqual([kind === "resume" ? "thread/resume" : "thread/start"]);
  expect(old.events).toEqual([]);
  const reopened = run({ resume: kind === "resume" });
  await reopened.first;
  expect(await reopened.complete()).toContainEqual({ type: "completed" });
});

it("does not treat the private server closing during Stop as a completion receipt", async () => {
  const f = run({
    onInterrupt: send => send({ method: "connection/closed", params: { message: "exited during Stop" } }),
  });
  await f.first;
  f.controller.abort();
  await expect(f.iterator.next()).rejects.toThrow();
  f.send(finish);
  expect(f.events.at(-1)).toMatchObject({ pending: true, pendingTurnId: "current" });
  expect(f.events.at(-1)?.lastTurnId).toBeUndefined();
  expect(f.targets).toEqual([parent]);
});
