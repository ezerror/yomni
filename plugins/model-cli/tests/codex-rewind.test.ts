import type { ModelRequest } from "@yomni/contracts";
import { expect, it, vi } from "vitest";
import { CodexRuntime, type ThreadBinding } from "../src/protocols/codex-runtime";
import { codexEditBase } from "../src/protocols/codex-rewind";
import { harnessTurnInput } from "../src/protocols/session-input";
import type { AgentRpc, RpcMessage } from "../src/transport/stdio-rpc";

const kept = { id: "kept", status: "completed" };
const foreign = { id: "foreign", status: "completed" };
const user = { id: "one", role: "user" as const, content: "kept context", createdAt: "now" };
const replacement = { ...user, id: "new", previousLinkIds: ["old"], content: "replacement" };
const selection = { profileId: "test", model: "model", reasoningEffort: "medium" as const };

function fixture(first = false, interrupted = false) {
  const abort = new AbortController();
  const prefix = first ? [] : [user];
  const seed = {
    sessionId: "s", runId: "r", messages: prefix, signal: abort.signal, tools: [],
  } as unknown as ModelRequest;
  const prior = first ? undefined : {
    ...harnessTurnInput(seed).checkpoint, threadId: "t", lastTurnId: kept.id,
  };
  const before = harnessTurnInput({
    ...seed, messages: [...prefix, { ...user, id: "old", content: "obsolete" }],
  }, prior);
  const request: ModelRequest = { ...seed, messages: [...prefix, replacement] };
  const original: ThreadBinding = {
    threadId: "t", ...before.checkpoint,
    codexEdit: codexEditBase(before, "t")!,
    ...(interrupted
      ? { pending: true, pendingTurnId: "target", ...(prior && { lastTurnId: prior.lastTurnId }) }
      : { lastTurnId: "target" }),
  };
  const target = { id: "target", status: interrupted ? "interrupted" : "completed" };
  const calls: string[] = [];
  const state = {
    saved: original, calls, abort, request,
    policy: {} as Record<string, unknown>, diagnostic: vi.fn(),
    turns: first ? [target] : [target, kept],
    thread: { id: "t", status: { type: "idle" }, historyMode: "paginated" },
    revert: "ok", disconnected: false, pageSize: 2, badPage: undefined as unknown,
    onSave: (_value: ThreadBinding) => {},
    emit: (_message: RpcMessage) => {},
  };
  const rpc: AgentRpc = {
    subscribe(listener) { state.emit = listener; return () => {}; },
    notify: vi.fn(), reply: vi.fn(), reject: vi.fn(), close: vi.fn(),
    async request<T>(method: string, params: any): Promise<T> {
      calls.push(method);
      if (state.disconnected) throw new Error("disconnected");
      if (method === "thread/resume" || method === "thread/read") return { thread: state.thread, ...state.policy } as T;
      if (method === "thread/turns/list") {
        if (state.badPage) return state.badPage as T;
        const start = Number(params.cursor);
        const end = start + Math.min(state.pageSize, params.limit);
        return {
          data: state.turns.slice(start, end),
          nextCursor: state.turns.length > end ? String(end) : null,
        } as T;
      }
      if (method === "thread/revert") {
        expect(params).toEqual({ threadId: "t", beforeTurnId: "target" });
        expect(state.saved).toMatchObject({ pending: true, codexRewind: { beforeTurnId: "target" } });
        if (state.revert !== "unchanged") state.turns.shift();
        if (state.revert === "foreign") state.turns.unshift(foreign);
        if (state.revert === "disconnect") state.disconnected = true;
        if (state.revert === "bad-receipt") return { thread: { id: "other" } } as T;
        if (state.revert !== "ok") throw new Error("response lost");
        return { thread: state.thread } as T;
      }
      if (method === "turn/start") {
        expect(params.threadId).toBe("t");
        expect(params.input[0].text).toBe("replacement");
        const turn = { id: "new-turn", status: "completed" };
        state.emit({ method: "turn/completed", params: { threadId: "t", turn } });
        return { turn } as T;
      }
      throw new Error("unexpected " + method);
    },
  };
  const run = async () => {
    const runtime = new CodexRuntime({
      connect: async () => rpc,
      approve: async () => false,
      load: async () => structuredClone(state.saved),
      diagnostic: state.diagnostic,
      save: async (_, value) => { state.saved = structuredClone(value); state.onSave(value); },
      restoreUnsent: async (_, pending, previous) => {
        expect(state.saved).toEqual(pending);
        state.saved = previous!;
      },
    }, selection);
    for await (const _event of runtime.run(state.request)) { /* drain */ }
  };
  return Object.assign(state, { run, original });
}

it.each([true, false])("verifies a paged predecessor before editing (interrupted %s)", async interrupted => {
  const f = fixture(false, interrupted);
  f.pageSize = 1;
  f.turns.push({ id: "older", status: "failed" });
  f.onSave = () => f.emit({ method: "turn/started", params: { threadId: "another" } });
  await f.run();
  expect(f.calls.filter(method => !["thread/read", "thread/turns/list"].includes(method)))
    .toEqual(["thread/resume", "thread/revert", "turn/start"]);
  expect(f.saved).toMatchObject({ threadId: "t", lastTurnId: "new-turn", lastMessageId: "new" });
  expect(f.saved.codexEdit).toEqual(f.original.codexEdit);
  expect(f.saved.codexRewind).toBeUndefined();
});

it.each(["busy", "legacy", "different thread", "newer turn", "wrong status", "missing predecessor",
  "wrong predecessor", "changed transcript", "missing cursor", "empty page with cursor", "duplicate id",
  "unseen predecessor", "target absent"] as const)("refuses to rewind on %s", async reason => {
  const f = fixture(reason === "unseen predecessor", true);
  switch (reason) {
    case "busy": f.thread.status.type = "active"; break;
    case "legacy": f.thread.historyMode = "legacy"; break;
    case "different thread": f.thread.id = "other"; break;
    case "newer turn": f.turns.unshift(foreign); break;
    case "wrong status": f.turns[0]!.status = "completed"; break;
    case "missing predecessor": f.turns.pop(); break;
    case "wrong predecessor": f.turns[1] = foreign; break;
    case "changed transcript": f.request = { ...f.request, messages: [{ ...user, content: "changed" }, replacement] }; break;
    case "missing cursor": f.badPage = { data: f.turns }; break;
    case "empty page with cursor": f.badPage = { data: [], nextCursor: "1" }; break;
    case "duplicate id": f.turns[1] = f.turns[0]!; break;
    case "unseen predecessor": f.turns.push(foreign); break;
    case "target absent": f.turns.shift(); break;
  }
  await expect(f.run()).rejects.toThrow(/Codex/);
  expect(f.calls).not.toContain("thread/revert");
  expect(f.calls).not.toContain("turn/start");
  expect(f.saved).toEqual(f.original);
});

it.each(["abort", "notification", "silent advance"] as const)("detects %s while saving intent", async reason => {
  const f = fixture();
  f.onSave = () => {
    if (reason === "abort") f.abort.abort();
    if (reason === "notification") f.emit({ method: "turn/started", params: { threadId: "t" } });
    if (reason === "silent advance") f.turns.unshift(foreign);
  };
  await expect(f.run()).rejects.toThrow();
  expect(f.calls).not.toContain("thread/revert");
  expect(f.calls).not.toContain("turn/start");
  expect(f.saved).toEqual(f.original);
});

it.each(["unchanged", "foreign", "bad-receipt"])("blocks delivery after %s", async result => {
  const f = fixture();
  f.revert = result;
  await expect(f.run()).rejects.toThrow(/edited history/);
  expect(f.saved.codexRewind?.beforeTurnId).toBe("target");
  if (result !== "bad-receipt") await expect(f.run()).rejects.toThrow(/edited history/);
  expect(f.calls.filter(method => method === "thread/revert")).toHaveLength(1);
  expect(f.calls).not.toContain("turn/start");
});

it.each([true, false])("reconciles a lost response immediately (first %s)", async first => {
  const f = fixture(first, true);
  f.revert = "lost";
  await f.run();
  expect(f.calls.filter(method => method === "thread/revert")).toHaveLength(1);
  expect(f.calls.filter(method => method === "turn/start")).toHaveLength(1);
});

it.each([true, false])("recovers a durable edit on restart only with proof (first %s)", async first => {
  const f = fixture(first);
  f.revert = "disconnect";
  await expect(f.run()).rejects.toThrow(/disconnected/);
  f.disconnected = false;
  const edit = f.request;
  f.request = { ...edit, messages: [user] };
  await expect(f.run()).rejects.toThrow(/edited history/);
  f.request = edit;
  f.turns.unshift(foreign);
  await expect(f.run()).rejects.toThrow(/edited history/);
  expect(f.calls).not.toContain("turn/start");
  f.turns.shift();
  await f.run();
  expect(f.calls.filter(method => method === "thread/revert")).toHaveLength(1);
  expect(f.calls.filter(method => method === "turn/start")).toHaveLength(1);
  expect(f.saved.codexRewind).toBeUndefined();
});

it("retains the intent when another writer intervenes before delivery", async () => {
  const f = fixture();
  f.onSave = value => {
    if (!value.codexRewind) f.turns.unshift(foreign);
  };
  await expect(f.run()).rejects.toThrow(/edited history/);
  expect(f.calls).not.toContain("turn/start");
  expect(f.saved.codexRewind?.beforeTurnId).toBe("target");
});

it("records a policy discrepancy on interrupted edit without replaying the original turn", async () => {
  const f = fixture(false, true);
  f.policy = { sandbox: "read-only", approvalPolicy: "on-request", approvalsReviewer: "user" };
  await f.run();
  expect(f.diagnostic).toHaveBeenCalledExactlyOnceWith({
    operation: "cli.codex.policy.resume.ask.sandbox.workspace-write.read-only",
    level: "warn", code: "CONFLICT",
  }, f.request.sessionId);
  expect(f.calls.filter(method => method === "turn/start")).toHaveLength(1);
  expect(f.saved.lastMessageId).toBe("new");
  expect(f.saved.pending).toBeUndefined();
});
