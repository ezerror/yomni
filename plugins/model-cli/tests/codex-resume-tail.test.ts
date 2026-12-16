import { expect, it, vi } from "vitest";
import type { ModelRequest } from "@yomni/contracts";
import type { ThreadBinding } from "../src/adapter";
import { CodexRuntime } from "../src/protocols/codex-runtime";
import type { AgentRpc, RpcMessage } from "../src/transport/stdio-rpc";

const confirmed = { id: "confirmed", status: "completed" };
const ok = { data: [confirmed], nextCursor: "older" };
function fixture(page: unknown, options: {
  imported?: boolean; legacy?: boolean; unanchored?: boolean; duringSave?: string; active?: boolean;
} = {}) {
  const previous: ThreadBinding = {
    threadId: "thread", lastMessageId: "one",
    ...(!options.unanchored && { lastTurnId: confirmed.id }),
    ...(options.imported && { requireSameThread: true }),
  };
  let record = previous;
  let emit!: (frame: RpcMessage) => void;
  const calls: string[] = [];
  const rpc: AgentRpc = {
    subscribe(fn) { emit = fn; return () => {}; }, notify() {}, reply() {}, reject() {}, close() {},
    async request<T>(method: string, params: any): Promise<T> {
      calls.push(method);
      if (method === "thread/resume") return { thread: {
        id: "thread", historyMode: options.legacy ? "legacy" : "paginated",
        status: { type: options.active ? "active" : "idle" },
      } } as T;
      if (method === "thread/turns/list") {
        expect(params).toMatchObject({ threadId: "thread", limit: 1, sortDirection: "desc", itemsView: "notLoaded" });
        if (page instanceof Error) throw page;
        return page as T;
      }
      if (method !== "turn/start") throw new Error("Unexpected method: " + method);
      const turn = { id: "new", status: "completed" };
      emit({ method: "turn/completed", params: { threadId: "thread", turn } });
      return { turn } as T;
    },
  };
  const restore = vi.fn(async () => { record = previous; });
  const runtime = new CodexRuntime({
    connect: async () => rpc, approve: async () => false,
    load: async () => previous,
    save: async (_, binding) => {
      record = binding;
      if (binding.pending && !binding.pendingTurnId && options.duringSave)
        emit({ method: "turn/started", params: { threadId: options.duringSave, turn: { id: "foreign" } } });
    },
    restoreUnsent: restore,
  }, { profileId: "local", model: "m", reasoningEffort: "none" });
  const run = async () => {
    for await (const _event of runtime.run({
      sessionId: "s" as ModelRequest["sessionId"], runId: "r" as ModelRequest["runId"],
      tools: [], signal: AbortSignal.timeout(3000),
      messages: ["one", "two"].map(id => ({ id, role: "user", createdAt: "", content: id })),
    })) { /* drain */ }
  };
  return { run, calls, previous, current: () => record, restore };
}

for (const imported of [true, false]) {
  const kind = imported ? "imported" : "native";
  it.each([
    ["empty", { data: [], nextCursor: null }],
    ["rolled back", { data: [{ ...confirmed, id: "older" }], nextCursor: null }],
    ["newer", { data: [{ ...confirmed, id: "external" }], nextCursor: "cursor" }],
    ["busy", { data: [{ ...confirmed, status: "inProgress" }], nextCursor: null }],
    ["no status", { data: [{ id: confirmed.id }], nextCursor: null }],
    ["duplicate", { data: [confirmed, confirmed], nextCursor: null }],
    ["unavailable", new Error("thread not found")],
    ["wrong thread", { ...ok, threadId: "other" }],
  ] as const)("rejects " + kind + " history on %s without a fallback delivery", async (_, page) => {
    const test = fixture(page, { imported });
    await expect(test.run()).rejects.toThrow(/history/i);
    expect(test.calls).not.toContain("turn/start");
    expect(test.calls).not.toContain("thread/start");
    expect(test.current()).toEqual(test.previous);
  });
  it("keeps the " + kind + " checkpoint when a turn starts during save", async () => {
    const test = fixture(ok, { imported, duringSave: "thread" });
    await expect(test.run()).rejects.toThrow(/activity|history/i);
    expect(test.calls).not.toContain("turn/start");
    expect(test.current()).toEqual(test.previous);
    expect(test.restore).toHaveBeenCalledOnce();
  });
  it("resumes the same " + kind + " thread with matching tail and unrelated activity", async () => {
    const test = fixture(ok, { imported, duringSave: "elsewhere" });
    await test.run();
    expect(test.calls).toContain("thread/turns/list");
    expect(test.calls.filter(method => method === "turn/start")).toHaveLength(1);
    expect(test.current()).toMatchObject({ lastTurnId: "new" });
  });
}

it("does not send while the resumed thread reports an active writer", async () => {
  const test = fixture(ok, { active: true });
  await expect(test.run()).rejects.toThrow(/busy|history/i);
  expect(test.calls).not.toContain("turn/start");
  expect(test.current()).toEqual(test.previous);
});

it.each([{ legacy: true }, { unanchored: true }])("keeps older Codex checkpoints usable %j", async options => {
  const test = fixture(undefined, options);
  await test.run();
  expect(test.calls).toEqual(["thread/resume", "turn/start"]);
});

it("resumes from a verified interrupted turn", async () => {
  const test = fixture({ data: [{ ...confirmed, status: "interrupted" }], nextCursor: null });
  await test.run();
  expect(test.current()).toMatchObject({ lastTurnId: "new" });
});
