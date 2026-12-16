import { EventEmitter } from "node:events";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { PassThrough, Writable } from "node:stream";
import { expect, it, vi } from "vitest";
import type { ModelRequest } from "@yomni/contracts";
import type { ThreadBinding } from "../src/adapter";
import { ClaudeChannel } from "../src/protocols/claude-channel";
import { ClaudeStartup, MissingClaudeSession } from "../src/protocols/claude-startup";
import { ClaudeRuntime } from "../src/protocols/claude-runtime";

type Frame = Record<string, any>;
const session = "previous-thread";
const prior = { threadId: session, lastMessageId: "one" };
const queuedCapability = "interrupt_cancel_queued_v1";

function dispatch(options: {
  modern?: boolean;
  started?: boolean;
  foreignQueue?: boolean;
  receipt?: (id: string) => Frame;
  cancellation?: boolean;
  terminal?: (id: string) => Frame | undefined;
  complete?: boolean;
  resultFirst?: boolean;
  newSession?: boolean;
  beforeInit?: Frame[];
  afterSend?: Frame[];
  onWithdraw?: "started" | "cancelled";
  hook?: "dropped" | "echoed" | "tool" | "slash";
} = {}) {
  const abort = new AbortController();
  const calls: Frame[] = [];
  let saved: ThreadBinding | undefined = options.newSession ? undefined : prior;
  let user: Frame = {};
  const spawn = () => {
    const child = new EventEmitter() as ChildProcessWithoutNullStreams;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => true;
    const emit = (frame: Frame) => {
      (child.stdout as PassThrough).write(JSON.stringify(frame) + "\n");
    };
    const root = (fields: Frame) => emit({ session_id: user.session_id, ...fields });
    const lifecycle = (state: string, command_uuid = user.uuid) =>
      root({ type: "command_lifecycle", command_uuid, state });
    const finish = () => {
      const fields = options.terminal
        ? options.terminal(user.uuid)
        : { user_message_uuid: user.uuid, user_message_uuids: [user.uuid] };
      if (fields) root({
        type: "result", subtype: options.complete ? "success" : "error_during_execution",
        terminal_reason: options.complete ? "completed" : "aborted_streaming", ...fields,
      });
    };
    child.stdin = new Writable({
      write(chunk, _, done) {
        const frame = JSON.parse(String(chunk));
        calls.push(frame);
        const reply = (response: Frame) => emit({ type: "control_response", response: {
          request_id: frame.request_id, subtype: "success", response,
        } });
        if (frame.request?.subtype === "initialize") {
          options.beforeInit?.forEach(emit);
          reply({});
        }
        if (frame.type === "user") {
          user = frame;
          options.afterSend?.forEach(emit);
          lifecycle("queued");
          if (options.started) lifecycle("started");
          if (options.foreignQueue) lifecycle("queued", "unrelated");
          root({ type: "system", subtype: "init", capabilities: options.modern ? [queuedCapability, "msg_lifecycle_v1"] : [] });
          if (options.complete) finish();
          else root({ type: "system", subtype: "session_title_changed", title: "Ready" });
        }
        if (frame.request?.subtype === "interrupt") {
          if (options.resultFirst) finish();
          reply(options.receipt?.(user.uuid) ?? { still_queued: [] });
          if (options.hook) {
            if (options.hook === "echoed") root({ type: "user", uuid: user.uuid, isReplay: true, message: user.message });
            if (options.hook === "tool") root({ type: "assistant", message: { content: [{ type: "tool_use" }] } });
            root({ type: "user", uuid: "notice", parent_tool_use_id: null,
              message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] } });
          }
          if (!options.resultFirst) finish();
          if (options.hook) lifecycle("cancelled");
        }
        if (frame.request?.subtype === "cancel_async_message") {
          if (options.onWithdraw) lifecycle(options.onWithdraw);
          reply({ cancelled: options.cancellation === true });
        }
        done();
      },
    });
    return child;
  };
  const restore = vi.fn(async (_session: string, pending: ThreadBinding, previous?: ThreadBinding) => {
    expect(pending).toEqual(saved);
    saved = previous;
  });
  const runtime = new ClaudeRuntime("fixture", {
    load: async () => saved, save: async (_, value) => { saved = value; }, restoreUnsent: restore,
    approve: async () => false,
  }, { profileId: "p", model: "model", reasoningEffort: "none" }, spawn);
  const request = {
    sessionId: "chat", runId: "run", signal: abort.signal, tools: [],
    messages: [
      ...(!options.newSession ? [{ id: "one", role: "user", content: "old", createdAt: "" }] : []),
      { id: "two", role: "user", content: options.hook === "slash" ? "/goal help" : "current", createdAt: "" },
    ],
  } as unknown as ModelRequest;
  const run = async () => {
    for await (const event of runtime.run(request)) {
      if (event.type === "session-title") abort.abort();
    }
  };
  return { run, calls, saved: () => saved, restore, uuid: () => user.uuid };
}

const boot = { type: "system", session_id: "temporary-boot", subtype: "hook_started", hook_name: "SessionStart:resume" };

it.each([
  { newSession: true, frame: boot },
  { newSession: false, frame: { ...boot, hook_name: "SessionStart:startup" } },
  { newSession: true, frame: { ...boot, subtype: "init" } },
  { newSession: false, frame: { ...boot, subtype: "init" } },
  { newSession: false, frame: { type: "system", subtype: "init" } },
])("does not send a prompt after conflicting startup evidence %#", async ({ newSession, frame }) => {
  const f = dispatch({ newSession, beforeInit: [frame], complete: true });
  await expect(f.run()).rejects.toThrow(/session/i);
  expect(f.calls.some(call => call.type === "user")).toBe(false);
  expect(f.saved()).toEqual(newSession ? undefined : prior);
});

it("tolerates a temporary resume hook id until the actual session initializes", async () => {
  const f = dispatch({ complete: true, beforeInit: [boot, { ...boot, subtype: "hook_response" },
    { ...boot, subtype: "status" }] });
  await f.run();
  expect(f.saved()).toMatchObject({ threadId: session, lastMessageId: "two" });
  expect(f.saved()?.pending).toBeUndefined();
});

it("retains uncertainty if a different session announces itself after the send", async () => {
  const f = dispatch({ complete: true, afterSend: [{ ...boot, subtype: "init" }] });
  await expect(f.run()).rejects.toThrow(/session/i);
  expect(f.calls.filter(call => call.type === "user")).toHaveLength(1);
  expect(f.saved()?.pending).toBe(true);
});

it.each([true, false])("restores the prior binding after atomic queued withdrawal (first %s)", async first => {
  const f = dispatch({ modern: true, newSession: first, receipt: id => ({ still_queued: [], cancelled: [id] }),
    terminal: () => undefined });
  await expect(f.run()).rejects.toThrow();
  expect(f.uuid()).toMatch(/^[a-f0-9-]{36}$/);
  expect(f.calls.map(frame => frame.request ?? frame.type))
    .toEqual([{ subtype: "initialize", hooks: null }, "user", { subtype: "interrupt", cancel_queued: true }]);
  expect(f.restore).toHaveBeenCalledOnce();
  expect(f.saved()).toEqual(first ? undefined : prior);
});

// Same ordering as Orca's claude-replay-turn-resolution.test.ts: the
// result can precede lifecycle cancellation while a submit hook is running.
it.each(["dropped", "echoed", "tool", "slash"] as const)("distinguishes a pre-execution hook stop from %s", async hook => {
  const f = dispatch({ modern: true, started: true, hook });
  await expect(f.run()).rejects.toThrow();
  expect(f.restore).toHaveBeenCalledTimes(hook === "dropped" ? 1 : 0);
  expect(f.saved()?.lastMessageId).toBe(hook === "dropped" ? "one" : "two");
});

it.each(["confirmed", "refused", "started"])("withdraws just the queued UUID on a legacy CLI (%s)", async reason => {
  const f = dispatch({ receipt: id => ({ still_queued: [id] }), terminal: () => undefined,
    cancellation: reason !== "refused", onWithdraw: reason === "started" ? "started" : "cancelled" });
  await expect(f.run()).rejects.toThrow();
  expect(f.calls.filter(frame => frame.request?.subtype === "cancel_async_message").map(f => f.request))
    .toEqual([{ subtype: "cancel_async_message", message_uuid: f.uuid() }]);
  expect(f.calls.find(frame => frame.request?.subtype === "interrupt")?.request.cancel_queued).toBeUndefined();
  expect(f.restore).toHaveBeenCalledTimes(reason === "confirmed" ? 1 : 0);
  expect(f.saved()).toMatchObject(reason === "confirmed" ? prior : { pending: true });
});

it.each(["foreign", "mixed", "started", "contradictory", "malformed"])("retains uncertainty on %s evidence", async reason => {
  const f = dispatch({ modern: true, foreignQueue: reason === "foreign", started: reason === "started",
    receipt: id => {
      if (reason === "mixed") return { still_queued: [id, "other"] };
      if (reason === "malformed") return { still_queued: [], cancelled: true };
      if (reason === "contradictory") return { still_queued: [id], cancelled: [id] };
      return { still_queued: [], cancelled: [id] };
    }, terminal: () => undefined });
  await expect(f.run()).rejects.toThrow();
  expect(f.restore).not.toHaveBeenCalled();
  expect(f.saved()?.pending).toBe(true);
  expect(f.calls.some(frame => frame.request?.subtype === "cancel_async_message")).toBe(false);
  if (reason === "foreign") expect(f.calls.some(frame => frame.request?.cancel_queued)).toBe(false);
});

it.each([true, false])("confirms an active interrupt only on the matching input (result first %s)", async resultFirst => {
  const f = dispatch({ modern: true, started: true, resultFirst });
  await expect(f.run()).rejects.toThrow();
  expect(f.calls.at(-1)?.request).toEqual({ subtype: "interrupt", cancel_queued: true });
  expect(f.saved()?.pending).toBeUndefined();
  expect(f.saved()?.lastMessageId).toBe("two");
  expect(f.restore).not.toHaveBeenCalled();
});

it.each([true, false])("rejects a stale result from the same session (normal completion %s)", async complete => {
  const f = dispatch({ started: true, complete, terminal: () => ({ user_message_uuid: "stale" }) });
  await expect(f.run()).rejects.toThrow();
  expect(f.saved()?.pending).toBe(true);
});

it.each(["verified", "mixed", "unknown", "tool", "output", "later", "other", "queued", "slash"])(
  "only settles a single verified Claude rejection before work (%s)", async scenario => {
    const f = dispatch({
      complete: true, foreignQueue: scenario === "queued",
      ...(scenario === "slash" ? { hook: "slash" as const } : {}),
      afterSend: scenario === "tool"
        ? [{ type: "assistant", message: { content: [{ type: "tool_use", id: "t" }] } }]
        : scenario === "output" ? [{ type: "stream_event", event: { type: "message_start" } }] : [],
      terminal: id => ({
        is_error: true, api_error_status: 429, terminal_reason: "api_error",
        num_turns: scenario === "later" ? 2 : 1,
        ...(scenario === "unknown" ? {} : {
          user_message_uuid: id, user_message_uuids: scenario === "mixed" ? [id, "folded"] : [id],
        }),
        ...(scenario === "other" ? { session_id: "another" } : {}),
      }),
    });
    await expect(f.run()).rejects.toThrow(scenario === "other" ? /different input/ : /MODEL_CONNECTION_RATE_LIMIT/);
    expect(!!f.saved()?.pending).toBe(scenario !== "verified");
    expect(f.restore).not.toHaveBeenCalled();
    expect(f.calls.filter(call => call.type === "user")).toHaveLength(1);
  },
);

it.each(["folded", "omitted", "malformed"])("checks membership in Claude's result UUID list (%s)", async kind => {
  const f = dispatch({ started: true, complete: true, terminal: id => ({
    user_message_uuid: kind === "folded" ? "other" : id,
    user_message_uuids: kind === "folded" ? ["other", id] : kind === "omitted" ? ["other"] : "wrong",
  }) });
  if (kind === "folded") await f.run();
  else await expect(f.run()).rejects.toThrow();
  expect(!!f.saved()?.pending).toBe(kind !== "folded");
});

it.each(["fresh", "resume", "entry"] as const)(
  "replays a pre-initialize Claude refusal to late subscribers without restarting (%s)", async kind => {
    const child = new EventEmitter() as ChildProcessWithoutNullStreams;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = vi.fn(() => true);
    const proof = new ClaudeStartup(session, kind !== "fresh", kind === "entry" ? "last" : undefined);
    const channel = new ClaudeChannel("fixture", [], undefined, () => child, undefined, frame => proof.observe(frame));
    const early = kind === "fresh" ? { type:"system", subtype:"init", session_id:"other" } : {
      type:"result", session_id:session, subtype:"error_during_execution", num_turns:0, is_error:true,
      errors: [kind === "entry" ? "No message found with message.uuid of: last" :
        "No conversation found with session ID: " + session],
    };
    try {
      (child.stdout as PassThrough).write(JSON.stringify(early) + "\n");
      await vi.waitFor(() => expect(proof.error).toBeDefined());
      child.emit("close", 1);
      await expect(channel.initialize()).rejects.toBe(proof.error);
      await expect(channel.initialize()).rejects.toBe(proof.error);
      expect(proof.error instanceof MissingClaudeSession).toBe(kind !== "fresh");
      expect((child.stdin as PassThrough).read()).toBeNull();
      expect(child.kill).toHaveBeenCalledOnce();
    } finally { channel.close(); }
  },
);
