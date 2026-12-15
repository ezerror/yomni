import { it, expect, vi } from "vitest";
import type { AgentEvent, ModelRequest } from "@yomni/contracts";
import type { ThreadBinding } from "../src/adapter";
import type { AgentRpc, RpcMessage } from "../src/transport/stdio-rpc";
import { AcpRuntime } from "../src/protocols/acp-runtime";
import { openCodeActivity } from "../src/protocols/opencode-activity";
import { openCodeToolFormat } from "../src/protocols/acp-tool-format";

function fixture(canClose = true) {
  const saved: ThreadBinding[] = [];
  const events: AgentEvent[] = [];
  const calls: { method: string; params: any }[] = [];
  let emit!: (m: RpcMessage) => void;
  let respond!: (value: unknown) => void;
  let ready!: () => void;
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const controller = new AbortController();
  const reject = vi.fn();
  const rpc: AgentRpc = {
    async request<T>(method: string, params?: unknown): Promise<T> {
      calls.push({ method, params });
      if (method === "initialize")
        return {
          protocolVersion: 1,
          agentCapabilities: {
            sessionCapabilities: canClose ? { close: {} } : {},
          },
        } as T;
      if (method === "session/new") return { sessionId: "root" } as T;
      if (method === "session/prompt") {
        ready();
        return new Promise<unknown>((resolve) => {
          respond = resolve;
        }) as Promise<T>;
      }
      return {} as T;
    },
    subscribe(fn) {
      emit = fn;
      return () => {};
    },
    reply() {},
    reject,
    close() {},
    notify(method, params) {
      calls.push({ method, params });
    },
  };
  const runtime = new AcpRuntime(
    () => rpc,
    {
      load: async () => undefined,
      save: async (_, b) => {
        saved.push(b);
      },
      approve: async () => false,
    },
    { model: "m", profileId: "p", reasoningEffort: "none" },
    { activity: openCodeActivity, toolFormat: openCodeToolFormat },
  );
  const result = (async () => {
    for await (const e of runtime.run({
      sessionId: "chat" as ModelRequest["sessionId"],
      runId: "run" as ModelRequest["runId"],
      tools: [],
      messages: [{ id: "1", role: "user", createdAt: "", content: "do it" }],
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(2500)]),
    }))
      events.push(e);
  })().then(
    () => "ok",
    (e) => String(e),
  );
  function child(
    childSessionId: string,
    parentSessionId = "root",
    title = "Review",
  ) {
    const send = (fields: object) =>
      emit({
        method: "opencode/session/child_update",
        params: {
          rootSessionId: "root",
          childSessionId,
          parentSessionId,
          title,
          ...fields,
        },
      });
    return {
      send,
      status: (status: string) => send({ type: "status", status }),
      update: (update: object) => send({ type: "update", update }),
      says: (text: string) =>
        send({
          type: "update",
          update: {
            sessionUpdate: "agent_message_chunk",
            messageId: "answer",
            content: { type: "text", text },
          },
        }),
    };
  }
  const finish = async () => {
    respond({ stopReason: "end_turn" });
    await vi.waitFor(() => expect(saved.at(-1)?.pending).toBeFalsy());
  };
  return {
    child,
    started,
    finish,
    result,
    calls,
    saved,
    events,
    controller,
    reject,
    emit: (m: RpcMessage) => emit(m),
    rows: () =>
      events.filter(
        (e): e is Extract<AgentEvent, { type: "external-tool" }> =>
          e.type === "external-tool",
      ),
  };
}

it("saves the parent before the OpenCode background result and closes exactly once", async () => {
  const f = fixture();
  await f.started;
  const task = f.child("session-private");
  task.status("created");
  task.status("running");
  await f.finish();
  const premature = f.events.some((e) => e.type === "completed");
  task.says("DONE");
  task.status("completed");
  expect(await f.result).toBe("ok");
  expect(premature).toBe(false);
  expect(f.events.at(-1)).toEqual({ type: "completed" });
  expect(f.rows().at(-1)).toMatchObject({
    name: "subAgent",
    input: { description: "Review" },
    output: "DONE",
    status: "completed",
  });
  expect(JSON.stringify(f.events)).not.toContain("session-private");
  expect(f.saved).toHaveLength(2);
});

it("routes nested helpers and repeated runs independently without leaking their answers to the parent", async () => {
  const f = fixture();
  await f.started;
  const owner = f.child("sub"),
    nested = f.child("leaf", "sub", "Check");
  owner.status("running");
  for (const value of ["first", "second"]) {
    nested.status("running");
    nested.says(value);
    nested.status("completed");
  }
  owner.says("main helper");
  await f.finish();
  owner.status("completed");
  expect(await f.result).toBe("ok");
  const tools = f.rows().filter((e) => e.status === "completed");
  expect(tools.map((t) => t.output)).toEqual([
    "first",
    "second",
    "main helper",
  ]);
  expect(new Set(tools.map((t) => t.id)).size).toBe(3);
  expect(f.events.some((e) => e.type === "text-delta")).toBe(false);
});

it("isolates late actions, replay, changed owners, foreign roots and thought chunks", async () => {
  const f = fixture();
  await f.started;
  const task = f.child("sub");
  task.status("running");
  await f.finish();
  f.emit({
    method: "session/request_permission",
    id: 3,
    params: { sessionId: "root" },
  });
  f.emit({
    method: "session/update",
    params: {
      sessionId: "root",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "late" },
      },
    },
  });
  task.send({ type: "status", status: "completed", _meta: { isReplay: true } });
  task.send({ type: "status", status: "completed", rootSessionId: "other" });
  task.send({ type: "status", status: "completed", sessionId: "other" });
  task.send({
    type: "status",
    status: "completed",
    parentSessionId: "another",
  });
  task.update({
    sessionUpdate: "agent_thought_chunk",
    content: { type: "text", text: "hidden" },
  });
  f.child("unknown").status("running");
  task.says("actual");
  task.status("completed");
  expect(await f.result).toBe("ok");
  expect(f.reject).toHaveBeenCalledOnce();
  expect(
    f
      .rows()
      .map((e) => e.output)
      .filter(Boolean),
  ).toEqual(["actual"]);
  expect(
    f.events.some(
      (e) => e.type === "text-delta" || e.type === "thinking-delta",
    ),
  ).toBe(false);
});

it.each([true, false])(
  "stops only live children after a parent receipt with close support %s",
  async (supported) => {
    const f = fixture(supported);
    await f.started;
    f.child("old").status("running");
    f.child("old").status("completed");
    f.child("active").status("running");
    f.child("stray", "unknown").status("running");
    await f.finish();
    f.controller.abort();
    expect(await f.result).not.toBe("ok");
    expect(
      f.calls
        .filter((c) => c.method === "session/close")
        .map((c) => c.params.sessionId),
    ).toEqual(supported ? ["active"] : []);
    expect(f.calls.filter((c) => c.method === "session/cancel")).toHaveLength(
      0,
    );
    expect(f.saved.at(-1)?.pending).toBeFalsy();
  },
);

it("retains the parent receipt if the stream breaks before the helper result", async () => {
  const f = fixture();
  await f.started;
  f.child("sub").status("running");
  await f.finish();
  f.emit({ method: "connection/closed", params: { message: "pipe closed" } });
  expect(await f.result).toContain("pipe closed");
  expect(f.saved.at(-1)?.pending).toBeFalsy();
  expect(f.events.some((e) => e.type === "completed")).toBe(false);
});
