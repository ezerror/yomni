import { describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import type { ModelRequest, AgentEvent } from "@yomni/contracts";
import {
  CodexRuntime,
  type ThreadBinding,
} from "../src/protocols/codex-runtime";
import type { AgentRpc, RpcMessage } from "../src/transport/stdio-rpc";
import { StdioRpc } from "../src/transport/stdio-rpc";
import { codexTool } from "../src/protocols/tool-events";
import { harnessTurnInput } from "../src/protocols/session-input";
import type { AskNative } from "../src/protocols/native-questions";

it("only reports measurements supplied with a finished command", () => {
  const command = { id: "shell", type: "commandExecution", command: "exit 7" };
  expect(codexTool("item/completed", {
    item: { ...command, exitCode: 7, durationMs: null, aggregatedOutput: "stderr" },
  })).toMatchObject({
    status: "failed",
    output: "stderr",
    commandOutcome: { exitCode: 7 },
  });
  expect(codexTool("item/started", {
    item: { ...command, exitCode: 0, durationMs: 80 },
  })?.commandOutcome).toBeUndefined();
  expect(codexTool("item/completed", {
    item: { ...command, exitCode: null, durationMs: -1 },
  })?.commandOutcome).toBeUndefined();
});

it("preserves the diff and diagnostic text when Codex reports a declined patch", () => {
  const changes = [{ path: "todo.txt", kind: { type: "update" }, diff: "@@ -1 +1 @@\n-old\n+new" }];
  const item = { type: "fileChange", id: "patch", changes, aggregatedOutput: "Denied by user" };
  expect(codexTool("item/completed", { item: { ...item, status: "declined" } })).toMatchObject({
    status: "failed",
    input: { changes },
    output: JSON.stringify({ error: "PERMISSION_DENIED", reason: "user_rejected", message: "Denied by user" }),
  });
  expect(codexTool("item/completed", { item: { ...item, status: "failed" } })?.output).toBe("Denied by user");
});

class FixtureRpc implements AgentRpc {
  listeners = new Set<(event: RpcMessage) => void>();
  calls: Array<{ method: string; params: any }> = [];
  replies: unknown[] = [];
  closed = false;
  mode: "complete" | "approval" | "disconnect" | "wait" | "process" | "error" =
    "complete";
  writerConflicts = 0;
  turnPage: unknown;
  missingThread = false;
  permissionReply: Record<string, unknown> = {};
  emit(event: RpcMessage) {
    for (const listener of this.listeners) listener(event);
  }
  async request<T = any>(method: string, params: any): Promise<T> {
    this.calls.push({ method, params });
    if (method === "thread/resume" && this.missingThread)
      throw new Error("thread not found");
    if (
      (method === "thread/resume" || method === "turn/start") &&
      this.writerConflicts-- > 0
    )
      throw new Error("thread thread-1 already has an active writer");
    if (method === "thread/turns/list") return this.turnPage as T;
    if (method.startsWith("thread/"))
      return { thread: { id: "thread-1" }, ...this.permissionReply } as T;
    if (method === "turn/start") {
      if (this.mode === "error")
        this.emit({
          method: "error",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            willRetry: false,
            error: { message: "network connection failed" },
          },
        });
      if (this.mode === "disconnect")
        this.emit({
          method: "connection/closed",
          params: { message: "lost connection" },
        });
      if (this.mode === "approval")
        this.emit({
          id: 7,
          method: "item/commandExecution/requestApproval",
          params: { threadId: "thread-1", itemId: "shell", command: "test" },
        });
      if (this.mode === "complete") this.complete();
      if (this.mode === "process") {
        const item = (
          method: "started" | "completed",
          value: Record<string, unknown>,
        ) =>
          this.emit({
            method: `item/${method}`,
            params: { threadId: "thread-1", item: value },
          });
        item("started", {
          id: "intro",
          type: "agentMessage",
          phase: "commentary",
          text: "",
        });
        this.emit({
          method: "item/agentMessage/delta",
          params: {
            threadId: "thread-1",
            itemId: "intro",
            delta: "Inspecting",
          },
        });
        item("completed", {
          id: "intro",
          type: "agentMessage",
          phase: "commentary",
          text: "Inspecting",
        });
        item("started", { id: "reason-1", type: "reasoning", summary: [] });
        this.emit({
          method: "item/reasoning/summaryTextDelta",
          params: {
            threadId: "thread-1",
            itemId: "reason-1",
            summaryIndex: 0,
            delta: "Thinking",
          },
        });
        this.emit({
          method: "item/started",
          params: {
            threadId: "thread-1",
            item: {
              id: "cmd-1",
              type: "commandExecution",
              command: "pwd",
              commandActions: [{ type: "unknown", command: "pwd" }],
              status: "inProgress",
            },
          },
        });
        this.emit({
          method: "item/commandExecution/outputDelta",
          params: { threadId: "thread-1", itemId: "cmd-1", delta: "D:/\r\n" },
        });
        item("completed", {
          id: "reason-1",
          type: "reasoning",
          summary: ["Thinking", "Next part"],
        });
        this.emit({
          method: "item/completed",
          params: {
            threadId: "thread-1",
            item: {
              id: "cmd-1",
              type: "commandExecution",
              command: "pwd",
              commandActions: [{ type: "unknown", command: "pwd" }],
              status: "completed",
              aggregatedOutput: "D:/yomni",
              exitCode: 0,
              durationMs: 375,
            },
          },
        });
        item("completed", {
          id: "final",
          type: "agentMessage",
          phase: "final_answer",
          text: "answer",
        });
        const first = {
          inputTokens: 100,
          outputTokens: 25,
          reasoningOutputTokens: 9,
        };
        const second = {
          inputTokens: 120,
          outputTokens: 15,
          reasoningOutputTokens: 0,
        };
        const total = {
          inputTokens: 220,
          outputTokens: 40,
          reasoningOutputTokens: 9,
        };
        for (const tokenUsage of [
          { last: first, total: first },
          { last: second, total, modelContextWindow: 1000 },
          { last: second, total, modelContextWindow: 1000 },
        ])
          this.emit({
            method: "thread/tokenUsage/updated",
            params: { threadId: "thread-1", turnId: "turn-1", tokenUsage },
          });
        this.emit({
          method: "turn/completed",
          params: {
            threadId: "thread-1",
            turn: { id: "turn-1", status: "completed" },
          },
        });
      }
      return { turn: { id: "turn-1" } } as T;
    }
    return {} as T;
  }
  complete() {
    this.emit({
      method: "item/agentMessage/delta",
      params: { threadId: "thread-1", delta: "answer" },
    });
    this.emit({
      method: "turn/completed",
      params: {
        threadId: "thread-1",
        turn: { id: "turn-1", status: "completed" },
      },
    });
  }
  notify() {}
  reply(id: string | number, result: unknown) {
    this.replies.push({ id, result });
    if (this.mode === "approval") {
      this.emit({
        method: "item/completed",
        params: {
          threadId: "thread-1",
          item: { id: "shell", type: "commandExecution", command: "test", status: "declined" },
        },
      });
    }
    this.complete();
  }
  reject() {}
  subscribe(listener: (event: RpcMessage) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  close() {
    this.closed = true;
  }
}
const selection = {
  profileId: "connection",
  model: "example-model",
  reasoningEffort: "medium" as const,
};
const request = {
  sessionId: "session",
  runId: "run",
  signal: new AbortController().signal,
  tools: [],
  messages: [
    { id: "user-1", role: "user", content: "hello", createdAt: "now" },
  ],
} as unknown as ModelRequest;
async function collect(runtime: CodexRuntime, input = request) {
  const events: AgentEvent[] = [];
  for await (const event of runtime.run(input)) events.push(event);
  return events;
}

it.each([false,true])("does not send or recover a Codex turn in a different home (pending %s)",async pending=>{
  const home=join(process.cwd(),"first");
  const rpc=new FixtureRpc();
  const saves: ThreadBinding[]=[];
  const open=()=>new CodexRuntime({connect:async()=>rpc,load:async()=>saves.at(-1),
    save:async(_,binding)=>{saves.push(binding);},approve:async()=>false},selection);
  try {
    vi.stubEnv("CODEX_HOME",home);
    await collect(open());
    if (pending) saves.pop();
    const saved=saves.slice();
    const next={...request,runId:"next" as ModelRequest["runId"],messages:[...request.messages,
      {...request.messages[0]!,id:"user-2",content:"followup"}]};
    rpc.calls.length=0;
    vi.stubEnv("CODEX_HOME",join(process.cwd(),"second"));
    await expect(collect(open(),next)).rejects.toThrow(/original CLI configuration/);
    expect(rpc.calls).toHaveLength(0);
    expect(saves).toEqual(saved);
    expect(saved.every(row=>row.nativeRoot===home)).toBe(true);
    if(!pending){
      vi.stubEnv("CODEX_HOME",home+"/");
      await collect(open(),next);
      expect(rpc.calls.filter(row=>row.method==="thread/resume")).toHaveLength(1);
    }
  } finally {vi.unstubAllEnvs();}
});

it("isolates a managed Codex home from system home changes",async()=>{
  const isolatedHome=join(process.cwd(),"managed");
  const saves:ThreadBinding[]=[];
  const open=()=>new CodexRuntime({isolatedHome,connect:async()=>new FixtureRpc(),load:async()=>saves.at(-1),
    save:async(_,b)=>{saves.push(b);},approve:async()=>false},selection);
  try {
    vi.stubEnv("CODEX_HOME",join(process.cwd(),"first"));
    await collect(open());
    vi.stubEnv("CODEX_HOME",join(process.cwd(),"second"));
    await collect(open(),{...request,runId:"next" as ModelRequest["runId"],messages:[...request.messages,
      {...request.messages[0]!,id:"user-2",content:"followup"}]});
    expect(saves).toHaveLength(6);
    expect(saves.every(b=>b.nativeRoot===isolatedHome)).toBe(true);
  } finally {vi.unstubAllEnvs();}
});

it.each(["error","turn/completed"])("reports typed Codex quota on %s without logging provider text or replaying",async method=>{
  const rpc=new FixtureRpc();
  rpc.mode="wait";
  const diagnostic=vi.fn();
  const save=vi.fn(async()=>{});
  const runtime=new CodexRuntime({connect:async()=>rpc,load:async()=>undefined,save,diagnostic,approve:async()=>false},selection);
  const result=expect(collect(runtime)).rejects.toThrow(/^MODEL_CONNECTION_RATE_LIMIT$/);
  await vi.waitFor(()=>expect(rpc.calls.at(-1)?.method).toBe("turn/start"));
  const ids={threadId:"thread-1",turnId:"turn-1"};
  const error={codexErrorInfo:method==="error"?"usageLimitExceeded":{usageLimitExceeded:{}},message:"private account"};
  const report=(limitId:string,mins:number)=>rpc.emit({method:"account/rateLimits/updated",params:{rateLimits:{
    limitId,secondary:{usedPercent:100,resetsAt:Date.now()/1000+60*mins},
  }}});
  report("codex",60);
  report("other-model",10);
  rpc.emit({method:"error",params:{...ids,error,willRetry:true}});
  rpc.emit({method:"error",params:{...ids,error,turnId:"unrelated"}});
  rpc.emit({method,params:{...ids,...(method==="error"?{error}:{turn:{id:"turn-1",status:"failed",error}})}});
  await result;
  expect(diagnostic).toHaveBeenCalledOnce();
  expect(diagnostic).toHaveBeenCalledWith({level:"error",operation:"cli.codex.quota.weekly",
    code:"MODEL_CONNECTION_RATE_LIMIT",durationMs:expect.any(Number)},request.sessionId);
  expect(diagnostic.mock.calls[0]![0].durationMs).toBeGreaterThan(3500000);
  expect(JSON.stringify(diagnostic.mock.calls)).not.toContain("private");
  expect(rpc.calls.filter(r=>r.method==="turn/start")).toHaveLength(1);
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenNthCalledWith(1,request.sessionId,expect.objectContaining({pending:true}));
  expect(save).toHaveBeenLastCalledWith(request.sessionId,expect.objectContaining({pending:true,pendingTurnId:"turn-1"}));
});

const failureCases = [
  ["rateLimitExceeded", undefined, "throttle", "UNAVAILABLE"],
  ["responseTooManyFailedAttempts", 429, "throttle", "UNAVAILABLE"],
  ["serverOverloaded", undefined, "overload", "UNAVAILABLE"],
  ["policyCapacityUnavailable", undefined, "overload", "UNAVAILABLE"],
  ["flexUnavailable", undefined, "overload", "UNAVAILABLE"],
  ["modelNotFound", undefined, "model", "MODEL"],
  ["unauthorized", undefined, "auth", "AUTH"],
  ["httpConnectionFailed", 401, "auth", "AUTH"],
  ["responseStreamDisconnected", 401, "auth", "AUTH"],
  ["responseStreamConnectionFailed", 401, "auth", "AUTH"],
  ["responseTooManyFailedAttempts", 401, "auth", "AUTH"],
] as const;
for (const method of ["error", "turn/completed"]) {
  it.each(failureCases)(
    "classifies Codex %s %s on " +
      method +
      " without exposing the original detail",
    async (variant, status, operation, code) => {
      const rpc = new FixtureRpc();
      rpc.mode = "wait";
      const diagnostic = vi.fn();
      const save = vi.fn(async () => {});
      const runtime = new CodexRuntime(
        {
          connect: async () => rpc,
          load: async () => undefined,
          save,
          diagnostic,
          approve: async () => false,
        },
        selection,
      );
      const result = expect(collect(runtime)).rejects.toThrow(
        new RegExp("^MODEL_CONNECTION_" + code + "$"),
      );
      await vi.waitFor(() =>
        expect(rpc.calls.at(-1)?.method).toBe("turn/start"),
      );
      const ids = { threadId: "thread-1", turnId: "turn-1" };
      const error = {
        codexErrorInfo: status
          ? { [variant]: { httpStatusCode: status } }
          : variant,
        message: "private service message",
      };
      rpc.emit({
        method: "account/rateLimits/updated",
        params: {
          rateLimits: { limitId: "codex", secondary: { usedPercent: 100 } },
        },
      });
      rpc.emit({
        method,
        params: {
          ...ids,
          ...(method === "error"
            ? { error, willRetry: false }
            : { turn: { id: "turn-1", status: "failed", error } }),
        },
      });
      await result;
      expect(diagnostic).toHaveBeenCalledOnce();
      expect(diagnostic).toHaveBeenCalledWith(
        {
          level: "error",
          operation: "cli.codex." + operation,
          code: "MODEL_CONNECTION_" + code,
          ...(status ? { status } : {}),
        },
        request.sessionId,
      );
      expect(save).toHaveBeenLastCalledWith(
        request.sessionId,
        expect.objectContaining({ pending: true, pendingTurnId: "turn-1" }),
      );
      expect(rpc.calls.filter((c) => c.method === "turn/start")).toHaveLength(
        1,
      );
    },
  );
}

it.each([
  "same",
  "details",
  "foreign",
  "different",
  "explicit",
  "untyped",
  "non-http",
  "non-429",
  "missing-turn",
] as const)(
  "matches typed retry evidence to its own final Codex failure (%s)",
  async (mode) => {
    const rpc = new FixtureRpc();
    rpc.mode = "wait";
    const diagnostic = vi.fn();
    const runtime = new CodexRuntime(
      {
        connect: async () => rpc,
        load: async () => undefined,
        save: async () => {},
        diagnostic,
        approve: async () => false,
      },
      selection,
    );
    const matched = mode === "same" || mode === "details";
    const explicit = mode === "explicit";
    const result = expect(collect(runtime)).rejects.toThrow(
      matched
        ? /^MODEL_CONNECTION_UNAVAILABLE$/
        : explicit
          ? /^MODEL_CONNECTION_MODEL$/
          : /private/,
    );
    await vi.waitFor(() => expect(rpc.calls.at(-1)?.method).toBe("turn/start"));
    const ids = { threadId: "thread-1", turnId: "turn-1" };
    const retry = {
      codexErrorInfo: "rateLimitExceeded",
      message: "private",
      ...(mode === "details" ? { additionalDetails: "same detail" } : {}),
    };
    rpc.emit({
      method: "error",
      params: {
        ...ids,
        turnId:
          mode === "foreign"
            ? "another"
            : mode === "missing-turn"
              ? undefined
              : ids.turnId,
        error: retry,
        willRetry: true,
      },
    });
    const info =
      mode === "explicit"
        ? "modelNotFound"
        : mode === "untyped"
          ? undefined
          : mode === "non-http"
            ? { other: { httpStatusCode: 401 } }
            : mode === "non-429"
              ? { responseTooManyFailedAttempts: { httpStatusCode: 503 } }
              : "other";
    const error = {
      codexErrorInfo: info,
      message: ["different", "details", "non-http"].includes(mode)
        ? "new private"
        : "private",
      ...(mode === "details" ? { additionalDetails: "same detail" } : {}),
    };
    rpc.emit({
      method: "turn/completed",
      params: { ...ids, turn: { id: ids.turnId, status: "failed", error } },
    });
    await result;
    expect(diagnostic).toHaveBeenCalledTimes(matched || explicit ? 1 : 0);
    expect(JSON.stringify(diagnostic.mock.calls)).not.toContain("private");
  },
);

it("does not fail a recovered retry or attach its quota to another turn",async()=>{
  const rpc=new FixtureRpc();
  rpc.mode="wait";
  const diagnostic=vi.fn();
  const runtime=new CodexRuntime({connect:async()=>rpc,load:async()=>undefined,save:async()=>{},diagnostic,approve:async()=>false},selection);
  const result=collect(runtime);
  await vi.waitFor(()=>expect(rpc.calls.at(-1)?.method).toBe("turn/start"));
  const error={codexErrorInfo:"usageLimitExceeded",message:"provider detail"};
  rpc.emit({method:"error",params:{turnId:"turn-1",error,willRetry:true}});
  rpc.emit({method:"turn/completed",params:{turn:{id:"another",status:"failed",error}}});
  rpc.complete();
  expect((await result).at(-1)).toMatchObject({type:"completed"});
  expect(diagnostic).not.toHaveBeenCalled();
});

const choice = { id:"region", header:"Region", question:"Where?", options:[{label:"Local"},{label:"Remote"}] };
function questionFixture(ask: AskNative | undefined, params: Record<string, unknown>, method = "item/tool/requestUserInput") {
  const rpc = new FixtureRpc();
  rpc.mode = "wait";
  const approve = vi.fn(async () => true);
  const rejected = vi.fn(() => rpc.complete());
  rpc.reject = rejected;
  const runtime = new CodexRuntime({
    connect: async () => rpc, approve, save: async () => {}, load: async () => undefined,
    ...(ask && { ask }),
  }, selection);
  const event = {
    method, id: 0, params: { threadId:"thread-1", turnId:"turn-1", itemId:"tool-1", ...params },
  };
  const fire = async () => {
    await vi.waitFor(() => expect(rpc.calls.at(-1)?.method).toBe("turn/start"));
    rpc.emit(event);
  };
  return { runtime, rpc, approve, rejected, event, fire };
}

it("returns one grouped Codex reply with the original keys, including arbitrary text and custom choices", async () => {
  const ask = vi.fn(async () => ({ kind:"answers" as const, answers:[
    {questionId:"q2",optionIds:[],other:"typed"}, {questionId:"q1",optionIds:["o2"]},
    {questionId:"q3",optionIds:[],other:"custom"},
  ] }));
  const f = questionFixture(ask, { questions:[choice, {id:"notes",header:"Notes",options:null},
    {...choice,id:"alternate",isOther:true}] });
  const done = collect(f.runtime);
  await f.fire();
  f.rpc.emit(f.event);
  await done;
  expect(f.approve).not.toHaveBeenCalled();
  expect(ask).toHaveBeenCalledOnce();
  expect(f.rpc.replies).toEqual([{id:0,result:{answers:{
    region:{answers:["Remote"]},notes:{answers:["typed"]},alternate:{answers:["custom"]},
  }}}]);
});

it.each(["secret","duplicate","unavailable","cancel","wrong-option","partial"])(
  "does not submit an unusable Codex response (%s)", async scenario => {
    const ask = vi.fn(async () => scenario === "cancel" ? null : {
      kind:"answers" as const,answers:[{questionId:"q1",optionIds:["unknown"]}],
    });
    const questions = [{...choice,isSecret:scenario === "secret"}];
    if (scenario === "duplicate" || scenario === "partial")
      questions.push({...questions[0]!,id:scenario === "duplicate" ? "region" : "more"});
    const f = questionFixture(scenario === "unavailable" ? undefined : ask, {questions});
    const done = collect(f.runtime);
    await f.fire();
    await done;
    expect(f.approve).not.toHaveBeenCalled();
    expect(ask).toHaveBeenCalledTimes(["secret","duplicate","unavailable"].includes(scenario) ? 0 : 1);
    expect(f.rpc.replies).toEqual([]);
    expect(f.rejected).toHaveBeenCalledOnce();
  });

it.each(["resolved","completed"])("keeps streaming while a Codex question is pending and retires it on %s", async scenario => {
  let signal: AbortSignal | undefined;
  let finish!: () => void;
  const f = questionFixture(async (_key, _questions, cancel) => {
    signal = cancel;
    await new Promise<void>(resolve => { finish = resolve; cancel?.addEventListener("abort", () => resolve()); });
    return {kind:"answers",answers:[{questionId:"q1",optionIds:["o1"]}]};
  }, {questions:[choice],isBlocking:false});
  const events = f.runtime.run({...request,signal:AbortSignal.timeout(2500)})[Symbol.asyncIterator]();
  const first = events.next();
  await f.fire();
  f.rpc.emit({method:"item/agentMessage/delta",params:{threadId:"thread-1",delta:"still working"}});
  expect((await first).value).toMatchObject({type:"text-delta",text:"still working"});
  expect(signal?.aborted).toBe(false);
  const next = events.next();
  if (scenario === "resolved") {
    f.rpc.emit({method:"serverRequest/resolved",params:{threadId:"thread-1",requestId:0}});
    await vi.waitFor(() => expect(signal?.aborted).toBe(true));
  }
  f.rpc.complete();
  await next;
  while (!(await events.next()).done) { /* drain */ }
  expect(signal?.aborted).toBe(true);
  finish();
  expect(f.rpc.replies).toEqual([]);
  expect(f.rejected).not.toHaveBeenCalled();
});

it.each(["form","approval","url"])("keeps Codex MCP forms separate from other requests (%s)", async scenario => {
  const ask = vi.fn(async () => ({kind:"answers" as const, answers:[{questionId:"q1",optionIds:["o2"]}]}));
  const f = questionFixture(ask, {
    serverName:"Test server",message:"Pick",mode:scenario === "url" ? "url" : "form",
    requestedSchema:{type:"object",properties:{region:{type:"string",title:null,description:null,enum:["us","eu"]}},required:null},
    ...(scenario === "approval" && {_meta:{codex_approval_kind:"mcp_tool_call"}}),
  }, "mcpServer/elicitation/request");
  const done = collect(f.runtime);
  await f.fire();
  await done;
  expect(ask).toHaveBeenCalledTimes(scenario === "form" ? 1 : 0);
  expect(f.rpc.replies).toMatchObject([{id:0,result:scenario === "form"
    ? {action:"accept",content:{region:"eu"}} : {action:"decline"}}]);
});

const priorTurn = {
  id: "stopped-turn",
  status: "interrupted",
  items: [{ type: "userMessage", content: [{ type: "text", text: "hello" }] }],
};
const edited: ModelRequest = {
  ...request,
  runId: "edited-run" as ModelRequest["runId"],
  messages: [
    { ...request.messages[0]!, id: "earlier", content: "keep me" },
    { ...request.messages[0]!, id: "replacement", previousLinkIds: ["failed-edit", "user-1"], content: "new request" },
  ],
};
const stopped: ThreadBinding = {
  threadId: "old-thread",
  ...harnessTurnInput({ ...request, messages: [edited.messages[0]!, ...request.messages] }).checkpoint,
  pending: true,
  pendingTurnId: priorTurn.id,
};
function editFixture(binding: ThreadBinding, status = "interrupted") {
  const rpc = new FixtureRpc();
  rpc.turnPage = { data: [{ ...priorTurn, status }] };
  const saves: ThreadBinding[] = [];
  const runtime = new CodexRuntime({
    connect: async () => rpc,
    load: async () => binding,
    save: async (_, next) => { saves.push(next); },
    approve: async () => false,
  }, selection);
  return { runtime, rpc, saves };
}

it.each([true, false])("starts a clean thread for an explicit edit (interrupted: %s)", async (pending) => {
  const { runtime, rpc, saves } = editFixture({ ...stopped, pending });
  await collect(runtime, edited);
  expect(rpc.calls.map(({ method }) => method)).toEqual([
    ...(pending ? ["thread/turns/list"] : []), "thread/start", "turn/start",
  ]);
  if (pending) expect(rpc.calls[0]?.params.threadId).toBe("old-thread");
  const text = rpc.calls.at(-1)?.params.input[0].text;
  expect(text).toContain("keep me");
  expect(text).toContain("Current user input:\n\nnew request");
  expect(text).not.toContain("hello");
  expect(saves[0]).toMatchObject({ pending: true, threadId: "thread-1", lastMessageId: "replacement" });
  expect(saves.at(-1)?.pending).toBeUndefined();
});

it.each([
  ["active", {}, "inProgress"],
  ["completed outside Yomni", {}, "completed"],
  ["failed", {}, "failed"],
  ["different turn", { pendingTurnId: "foreign" }, "interrupted"],
  ["unacknowledged", { pendingTurnId: "" }, "interrupted"],
  ["pinned", { requireSameThread: true }, "interrupted"],
  ["unrelated edit", { lastMessageId: "different" }, "interrupted"],
] as const)("does not resend an edit after an uncertain or incompatible turn (%s)", async (_, changes, status) => {
  const { runtime, rpc, saves } = editFixture({ ...stopped, ...changes }, status);
  await expect(collect(runtime, edited)).rejects.toThrow(/unconfirmed/);
  expect(saves).toEqual([]);
  expect(rpc.calls.every(({ method }) => method === "thread/turns/list")).toBe(true);
});

const followUp: ModelRequest = {
  ...request,
  runId: "next-run" as ModelRequest["runId"],
  messages: [
    ...request.messages,
    {
      id: "partial",
      role: "assistant",
      content: "unfinished",
      createdAt: "now",
      sourceRunId: request.runId,
      outcome: "cancelled",
    },
    { ...request.messages[0]!, id: "user-2", content: "next" },
  ],
};

it.each([
  {
    name: "an acknowledged ID",
    binding: { pendingTurnId: priorTurn.id },
    page: { data: [{ ...priorTurn, items: [] }] },
  },
  {
    name: "the first legacy turn",
    binding: {},
    page: { data: [priorTurn], nextCursor: null },
  },
  {
    name: "a legacy turn following its saved anchor",
    binding: { lastTurnId: "anchor" },
    page: {
      data: [priorTurn, { id: "anchor", status: "completed" }],
      nextCursor: "older",
    },
  },
])(
  "resumes a confirmed interruption using $name without replaying it",
  async ({ binding, page }) => {
    const rpc = new FixtureRpc();
    rpc.turnPage = page;
    const saves: ThreadBinding[] = [];
    const runtime = new CodexRuntime(
      {
        connect: async () => rpc,
        load: async () => ({
          threadId: "thread-1",
          ...harnessTurnInput(request).checkpoint,
          pending: true,
          ...binding,
        }),
        save: async (_, next) => {
          saves.push(next);
        },
        approve: async () => false,
      },
      selection,
    );
    await collect(runtime, followUp);
    expect(rpc.calls.map((call) => call.method)).toEqual([
      "thread/turns/list",
      "thread/resume",
      "turn/start",
    ]);
    expect(rpc.calls[2]?.params.input[0].text).toBe("next");
    expect(saves[0]).toMatchObject({
      lastTurnId: priorTurn.id,
      lastMessageId: "user-1",
    });
    expect(saves[0]?.pending).toBeUndefined();
    expect(saves[2]).toMatchObject({
      lastTurnId: priorTurn.id,
      pending: true,
      pendingTurnId: "turn-1",
      lastMessageId: "user-2",
    });
    expect(saves.at(-1)?.pendingTurnId).toBeUndefined();
  },
);

it.each([
  {
    name: "an active turn",
    binding: { pendingTurnId: priorTurn.id },
    page: { data: [{ ...priorTurn, status: "inProgress" }] },
  },
  {
    name: "a completed turn without a Yomni result",
    binding: { pendingTurnId: priorTurn.id },
    page: { data: [{ ...priorTurn, status: "completed" }] },
  },
  {
    name: "a different acknowledged ID",
    binding: { pendingTurnId: "another-turn" },
    page: { data: [priorTurn] },
  },
  {
    name: "a different history prefix",
    binding: { historyHash: "wrong" },
    page: { data: [priorTurn], nextCursor: null },
  },
  {
    name: "different legacy text",
    binding: {},
    page: {
      data: [
        {
          ...priorTurn,
          items: [
            { type: "userMessage", content: [{ type: "text", text: "other" }] },
          ],
        },
      ],
      nextCursor: null,
    },
  },
  {
    name: "a missing legacy anchor",
    binding: { lastTurnId: "anchor" },
    page: { data: [priorTurn] },
  },
  {
    name: "unavailable history",
    binding: { pendingTurnId: priorTurn.id },
    page: undefined,
  },
  {
    name: "an ambiguous first legacy page",
    binding: {},
    page: { data: [priorTurn], nextCursor: "older" },
  },
])("keeps the unconfirmed checkpoint for $name", async ({ binding, page }) => {
  const rpc = new FixtureRpc();
  rpc.turnPage = page;
  const saves: ThreadBinding[] = [];
  const runtime = new CodexRuntime(
    {
      historyInputBudget: 32_768,
      connect: async () => rpc,
      load: async () => ({
        threadId: "thread-1",
        ...harnessTurnInput(request).checkpoint,
        pending: true,
        ...binding,
      }),
      save: async (_, next) => {
        saves.push(next);
      },
      approve: async () => false,
    },
    selection,
  );
  await expect(collect(runtime, followUp)).rejects.toThrow(/unconfirmed/);
  expect(saves).toEqual([]);
  expect(rpc.calls.every((call) => call.method === "thread/turns/list")).toBe(
    true,
  );
});

describe("Codex turn delivery and reply ordering", () => {
  it.each(["busy", "stalled", "disconnect"])(
    "keeps the checkpoint pending through %s on a real stdio pipe",
    async (mode) => {
      const code = `
      const send=value=>console.log(JSON.stringify(value));
      const mode=process.argv[1];
      const params={threadId:"thread-1",turn:{id:"turn-1",status:"inProgress"}};
      require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
        const {id,method,params:input}=JSON.parse(line);
        if(method==="thread/start")return send({id,result:{thread:{id:"thread-1"}}});
        if(method==="turn/start"){
          send({method:"turn/started",params});
          if(mode==="busy")return send({id,error:{message:"thread already has an active writer"}});
          send({method:"turn/completed",params:{...params,_meta:{isReplay:true},turn:{id:"turn-1",status:"completed"}}});
          if(mode==="disconnect"){
            send({id,result:{turn:{id:"turn-1"}}});
            process.stdin.destroy();
          }
          return;
        }
        if(method==="turn/interrupt"){
          send({method:"fixture/interrupt",params:input});
          return send({id,error:{message:"stop refused"}});
        }
        send({id,result:{}});
      });
    `;
      const controller = new AbortController();
      const rpc = new StdioRpc(process.execPath, ["-e", code, mode], false);
      const calls = vi.spyOn(rpc, "request");
      const stopped: unknown[] = [];
      rpc.subscribe((frame) => {
        if (frame.method === "turn/started" && mode === "stalled") controller.abort();
        if (frame.method === "fixture/interrupt") stopped.push(frame.params);
      });
      const saves: ThreadBinding[] = [];
      const runtime = new CodexRuntime(
        {
          connect: async () => rpc,
          load: async () => undefined,
          save: async (_, value) => {
            saves.push(value);
          },
          approve: async () => false,
        },
        selection,
      );
      try {
        await expect(
          collect(runtime, {
            ...request,
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]),
          }),
        ).rejects.toThrow(mode === "busy" ? /confirm/i : /closed|disconnected|abort/i);
        expect(calls.mock.calls.filter(([method]) => method === "turn/start")).toHaveLength(1);
        expect(stopped).toEqual(mode === "stalled" ? [{ threadId: "thread-1", turnId: "turn-1" }] : []);
        expect(saves.at(-1)?.pending).toBe(true);
        expect(saves.at(-1)?.pendingTurnId).toBe(mode === "disconnect" ? "turn-1" : undefined);
      } finally {
        rpc.close();
        await rpc.waitForExit();
      }
    },
    10000,
  );
  it.each(["turn/started", "turn/completed", "connection/closed", "item/started", "late-start"])(
    "never retries a busy response after %s has made delivery uncertain",
    async (evidence) => {
      const rpc = new FixtureRpc();
      rpc.mode = "wait";
      const call = rpc.request.bind(rpc);
      let sent = 0;
      rpc.request = async (method, params) => {
        const result = await call(method, params);
        if (method === "turn/start") {
          if (++sent === 1) {
            const emit = () =>
              rpc.emit({
                method: evidence === "late-start" ? "turn/started" : evidence,
                params: {
                  threadId: "thread-1",
                  turn: {
                    id: "turn-1",
                    status: evidence === "turn/completed" ? "completed" : "inProgress",
                  },
                  item: { id: "tool" },
                },
              });
            if (evidence === "late-start") setTimeout(emit, 5);
            else emit();
            throw new Error("thread already has an active writer");
          }
          rpc.complete();
        }
        return result;
      };
      const saves: ThreadBinding[] = [];
      let current = rpc;
      const runtime = new CodexRuntime(
        {
          connect: async () => current,
          load: async () => saves.at(-1),
          save: async (_, value) => {
            saves.push(value);
          },
          approve: async () => false,
        },
        selection,
      );
      await expect(collect(runtime)).rejects.toThrow(/confirm/i);
      expect(sent).toBe(1);
      expect(saves.at(-1)).toMatchObject({ pending: true });
      expect(saves.at(-1)?.pendingTurnId).toBeUndefined();
      current = new FixtureRpc();
      current.turnPage = { data: [{ id: "turn-1", status: "inProgress" }] };
      await expect(collect(runtime, { ...edited, messages: [edited.messages.at(-1)!] })).rejects.toThrow(
        /unconfirmed/,
      );
      expect(current.calls.some((c) => c.method === "turn/start")).toBe(false);
    },
  );
  it.each(["replayed", "foreign", "quiet"])(
    "retries a genuine writer refusal despite %s noise",
    async (mode) => {
      const rpc = new FixtureRpc();
      rpc.mode = "wait";
      const call = rpc.request.bind(rpc);
      let sent = 0;
      rpc.request = async (method, params) => {
        const result = await call(method, params);
        if (method === "turn/start") {
          if (++sent === 1) {
            if (mode !== "quiet")
              rpc.emit({
                method: "turn/started",
                params: {
                  threadId: mode === "foreign" ? "another" : "thread-1",
                  turn: { id: "old" },
                  _meta: { isReplay: mode === "replayed" },
                },
              });
            throw new Error("thread already has an active writer");
          }
          rpc.complete();
        }
        return result;
      };
      const runtime = new CodexRuntime(
        {
          connect: async () => rpc,
          load: async () => undefined,
          save: async () => {},
          approve: async () => false,
        },
        selection,
      );
      expect((await collect(runtime)).at(-1)?.type).toBe("completed");
      expect(sent).toBe(2);
    },
  );
  it.each(["frame", "turn", "item"])(
    "ignores replayed %s events before the receipt, including stale completion and approvals",
    async (where) => {
      const rpc = new FixtureRpc();
      rpc.mode = "wait";
      const call = rpc.request.bind(rpc);
      const approve = vi.fn(async () => false);
      const reject = vi.spyOn(rpc, "reject");
      rpc.request = async (method, params) => {
        const result = await call(method, params);
        if (method === "turn/start") {
          const meta = { isReplay: true };
          const replay = {
            threadId: "thread-1",
            turnId: "turn-1",
            ...(where === "frame"
              ? { _meta: meta }
              : where === "turn"
                ? { turn: { id: "turn-1", _meta: meta } }
                : { item: { id: "x", _meta: meta } }),
          };
          rpc.emit({ method: "item/agentMessage/delta", params: { ...replay, delta: "old" } });
          rpc.emit({
            method: "item/commandExecution/requestApproval",
            id: 51,
            params: { ...replay, itemId: "x", command: "test" },
          });
          rpc.emit({
            method: "turn/completed",
            params: {
              ...replay,
              turn: { ...("turn" in replay && replay.turn), id: "turn-1", status: "completed" },
            },
          });
          rpc.emit({ method: "connection/closed", params: { message: "lost live response" } });
        }
        return result;
      };
      const saves: ThreadBinding[] = [];
      const runtime = new CodexRuntime(
        {
          connect: async () => rpc,
          load: async () => undefined,
          save: async (_, value) => {
            saves.push(value);
          },
          approve,
        },
        selection,
      );
      const events: AgentEvent[] = [];
      await expect(
        (async () => {
          for await (const event of runtime.run(request)) events.push(event);
        })(),
      ).rejects.toThrow(/lost live response/);
      expect(events).toEqual([]);
      expect(approve).not.toHaveBeenCalled();
      expect(reject).toHaveBeenCalledTimes(1);
      expect(saves.at(-1)).toMatchObject({ pending: true, pendingTurnId: "turn-1" });
    },
  );
  it.each(["refused", "exit", "timeout"])(
    "keeps Stop pending and issues at most one interrupt on %s",
    async (kind) => {
      const rpc = new FixtureRpc();
      rpc.mode = "wait";
      const controller = new AbortController();
      const call = rpc.request.bind(rpc);
      rpc.request = async (method, params) => {
        const result = await call(method, params);
        if (method === "turn/start") {
          rpc.emit({ method: "turn/started", params: { threadId: "thread-1", turn: { id: "turn-1" } } });
          controller.abort();
          if (kind === "timeout") throw new Error("CLI request timed out: turn/start");
        }
        if (method === "turn/interrupt") {
          if (kind === "refused") throw new Error("refused");
          rpc.emit({ method: "connection/closed", params: { message: "server exited" } });
        }
        return result;
      };
      const saves: ThreadBinding[] = [];
      const runtime = new CodexRuntime(
        {
          connect: async () => rpc,
          load: async () => undefined,
          save: async (_, value) => {
            saves.push(value);
          },
          approve: async () => false,
        },
        selection,
      );
      vi.useFakeTimers();
      try {
        await expect(collect(runtime, { ...request, signal: controller.signal })).rejects.toThrow();
        await vi.advanceTimersByTimeAsync(600000);
        expect(rpc.calls.filter((c) => c.method === "turn/interrupt")).toEqual([
          { method: "turn/interrupt", params: { threadId: "thread-1", turnId: "turn-1" } },
        ]);
        expect(saves.at(-1)?.pending).toBe(true);
        expect(saves.at(-1)?.pendingTurnId).toBe(kind === "timeout" ? undefined : "turn-1");
        expect(rpc.closed).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    },
  );
  it.each([false, true])(
    "targets a late Start notification once when the reply stalls (receipt during Stop: %s)",
    async (late) => {
      const rpc = new FixtureRpc();
      rpc.mode = "wait";
      const controller = new AbortController();
      const stalled = Promise.withResolvers<void>();
      const call = rpc.request.bind(rpc);
      const close = rpc.close.bind(rpc);
      rpc.close = () => {
        close();
        stalled.resolve();
      };
      rpc.request = async (method, params) => {
        const result = await call(method, params);
        if (method === "turn/start") {
          controller.abort();
          setTimeout(
            () =>
              rpc.emit({
                method: "turn/started",
                params: { threadId: "thread-1", turn: { id: "turn-1" } },
              }),
            500,
          );
          await stalled.promise;
          if (!late) throw new Error("CLI disconnected");
        }
        if (method === "turn/interrupt") stalled.resolve();
        return result;
      };
      const saves: ThreadBinding[] = [];
      const runtime = new CodexRuntime(
        {
          connect: async () => rpc,
          load: async () => undefined,
          save: async (_, value) => {
            saves.push(value);
          },
          approve: async () => false,
        },
        selection,
      );
      vi.useFakeTimers();
      try {
        const stopped = expect(
          collect(runtime, { ...request, signal: controller.signal }),
        ).rejects.toThrow();
        await vi.advanceTimersByTimeAsync(10000);
        await stopped;
        expect(rpc.calls.filter((c) => c.method === "turn/interrupt")).toEqual([
          { method: "turn/interrupt", params: { threadId: "thread-1", turnId: "turn-1" } },
        ]);
        expect(saves.at(-1)?.pending).toBe(true);
        expect(saves.at(-1)?.pendingTurnId).toBe(late ? "turn-1" : undefined);
        expect(rpc.closed).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    },
  );
  it.each(["replay", "foreign", "completed", "conflict", "resumed"])(
    "does not guess a Stop target from %s activity without a receipt",
    async (kind) => {
      const rpc = new FixtureRpc();
      rpc.mode = "wait";
      const controller = new AbortController();
      const call = rpc.request.bind(rpc);
      rpc.request = async (method, params) => {
        const result = await call(method, params);
        if (method === "turn/start") {
          const p = {
            threadId: kind === "foreign" ? "other" : "thread-1",
            turn: { id: "turn-1" },
            _meta: { isReplay: kind === "replay" },
          };
          rpc.emit({ method: "turn/started", params: p });
          if (kind === "completed") rpc.emit({ method: "turn/completed", params: p });
          if (kind === "conflict")
            rpc.emit({ method: "turn/started", params: { ...p, turn: { id: "different" } } });
          controller.abort();
          throw new Error("CLI request timed out: turn/start");
        }
        return result;
      };
      const runtime = new CodexRuntime(
        {
          connect: async () => rpc,
          load: async () =>
            kind === "resumed" ? { threadId: "thread-1", lastMessageId: "user-0" } : undefined,
          save: async () => {},
          approve: async () => false,
        },
        selection,
      );
      await expect(
        collect(runtime, {
          ...request,
          signal: controller.signal,
          messages: [{ ...request.messages[0]!, id: "user-0" }, ...request.messages],
        }),
      ).rejects.toThrow(/timed out/);
      expect(rpc.calls.some((c) => c.method === "turn/interrupt")).toBe(false);
    },
  );
  it.each(["empty", "wrong-thread", "other-start"])(
    "does not accept a turn receipt marked %s as proof of completion",
    async (kind) => {
      const rpc = new FixtureRpc();
      rpc.mode = "wait";
      const call = rpc.request.bind(rpc);
      rpc.request = async (method, params) => {
        const result = await call(method, params);
        if (method === "turn/start") {
          if (kind === "other-start")
            rpc.emit({
              method: "turn/started",
              params: { threadId: "thread-1", turn: { id: "different" } },
            });
          if (kind === "wrong-thread") result.threadId = "other";
          if (kind === "empty") result.turn.id = "";
          rpc.emit({
            method: "turn/completed",
            params: { threadId: "thread-1", turn: { id: result.turn.id, status: "completed" } },
          });
          rpc.emit({ method: "connection/closed", params: { message: "closed" } });
        }
        return result;
      };
      const saves: ThreadBinding[] = [];
      const runtime = new CodexRuntime(
        {
          connect: async () => rpc,
          load: async () => undefined,
          save: async (_, value) => {
            saves.push(value);
          },
          approve: async () => false,
        },
        selection,
      );
      await expect(collect(runtime)).rejects.toThrow(/confirm/i);
      expect(saves.at(-1)?.pending).toBe(true);
      expect(saves.at(-1)?.pendingTurnId).toBeUndefined();
    },
  );
});

describe("Codex external runtime", () => {
  it.each(["write", "acknowledgement", "concurrent Stop"])(
    "interrupts once without replay when the accepted turn loses its %s",
    async (fault) => {
      let rpc = new FixtureRpc();
      rpc.mode = "wait";
      const controller = new AbortController();
      const restoreUnsent = vi.fn();
      let saved: ThreadBinding | undefined;
      const runtime = new CodexRuntime({
        connect: async () => rpc,
        load: async () => saved,
        save: async (_, binding) => {
          if (binding.pendingTurnId) {
            if (fault === "acknowledgement") saved = binding;
            if (fault === "concurrent Stop") controller.abort();
            throw new Error("receipt storage failed");
          }
          saved = binding;
        },
        restoreUnsent,
        approve: async () => false,
      }, selection);
      await expect(collect(runtime, { ...request, signal: controller.signal })).rejects.toThrow("receipt storage failed");
      expect(rpc.calls.filter(c => c.method === "turn/interrupt")).toEqual([
        { method: "turn/interrupt", params: { threadId: "thread-1", turnId: "turn-1" } },
      ]);
      expect(saved?.pending).toBe(true);
      expect(restoreUnsent).not.toHaveBeenCalled();
      rpc = new FixtureRpc();
      rpc.turnPage = { data: [{ id: "turn-1", status: "inProgress" }] };
      await expect(collect(runtime, { ...edited, messages: [edited.messages.at(-1)!] })).rejects.toThrow(/unconfirmed|active|busy/);
      expect(rpc.calls.some(c => c.method === "turn/start")).toBe(false);
    },
  );
  it("stops only the acknowledged turn when Stop races turn/start, then accepts an edit", async () => {
    const rpc = new FixtureRpc();
    const controller = new AbortController();
    const call = rpc.request.bind(rpc);
    rpc.mode = "wait";
    rpc.request = async (method, params) => {
      const result = await call(method, params);
      if (method === "turn/start") {
        controller.abort();
        await Promise.resolve();
        if (rpc.closed) throw new Error("lost start receipt");
      }
      return result;
    };
    let saved: ThreadBinding | undefined;
    let current = rpc;
    const runtime = new CodexRuntime({
      connect: async () => current,
      load: async () => saved,
      save: async (_, value) => { saved = value; },
      approve: async () => false,
    }, selection);
    await expect(collect(runtime, { ...request, signal: controller.signal })).rejects.toThrow();
    expect(rpc.calls.filter(({ method }) => method === "turn/interrupt")).toEqual([
      { method: "turn/interrupt", params: { threadId: "thread-1", turnId: "turn-1" } },
    ]);
    expect(saved).toMatchObject({ pending: true, pendingTurnId: "turn-1" });
    current = new FixtureRpc();
    current.turnPage = { data: [{ id: "turn-1", status: "interrupted" }] };
    await collect(runtime, { ...edited, messages: [edited.messages.at(-1)!] });
    expect(current.calls.map(({ method }) => method)).toEqual(["thread/turns/list", "thread/start", "turn/start"]);
    expect(current.calls.at(-1)?.params.input[0].text).toBe("new request");
  });

  it("rejects a resume reply naming a different Codex thread before sending", async () => {
    const rpc = new FixtureRpc();
    const save = vi.fn(async () => {});
    const runtime = new CodexRuntime({
      connect: async () => rpc,
      load: async () => ({ ...harnessTurnInput(request).checkpoint, threadId: "expected" }),
      save,
      approve: async () => false,
    }, selection);
    await expect(collect(runtime, followUp)).rejects.toThrow(/different/);
    expect(rpc.calls.map(({ method }) => method)).toEqual(["thread/resume"]);
    expect(save).not.toHaveBeenCalled();
  });
  it("only publishes title notifications for the current Codex thread", async () => {
    const rpc = new FixtureRpc();
    const complete = rpc.complete.bind(rpc);
    rpc.complete = () => {
      for (const threadId of ["another", "thread-1"])
        rpc.emit({ method: "thread/name/updated", params: { threadId, threadName: threadId + " name" } });
      complete();
    };
    const events = await collect(new CodexRuntime({
      connect: async () => rpc,
      load: async () => undefined,
      save: async () => {},
      approve: async () => false,
    }, selection));
    expect(events.filter(event => event.type === "session-title")).toEqual([
      { type: "session-title", title: "thread-1 name" },
    ]);
  });
  it("surfaces terminal CLI errors immediately instead of waiting for the image timeout", async () => {
    const rpc = new FixtureRpc();
    rpc.mode = "error";
    const phases: string[] = [];
    const runtime = new CodexRuntime(
      {
        connect: async () => rpc,
        load: async () => undefined,
        save: async () => {},
        approve: async () => false,
        imageTask: {
          references: [],
          progress: async (phase) => {
            phases.push(phase);
          },
        },
      },
      selection,
    );
    await expect(collect(runtime)).rejects.toThrow(
      "CODEX_REQUEST_FAILED: network connection failed",
    );
    expect(phases).toEqual([
      "connecting",
      "thread-created",
      "turn-started",
      "cli-error",
    ]);
    expect(rpc.closed).toBe(true);
  });
  it("keeps the Codex workspace sandbox with automatic approvals", async () => {
    const rpc = new FixtureRpc();
    await collect(
      new CodexRuntime(
        {
          connect: async () => rpc,
          load: async () => undefined,
          save: async () => {},
          approve: async () => false,
          approvalMode: () => "full",
        },
        selection,
      ),
    );
    expect(rpc.calls[0]?.params).toMatchObject({
      approvalPolicy: "never",
      sandbox: "workspace-write",
    });
  });
  it("keeps goal turns on the configured approval policy", async () => {
    const rpc = new FixtureRpc();
    await collect(
      new CodexRuntime(
        {
          connect: async () => rpc,
          load: async () => undefined,
          save: async () => {},
          approve: async () => false,
          approvalMode: () => "full",
        },
        selection,
        "goal",
      ),
    );
    expect(rpc.calls[0]?.params).toMatchObject({
      approvalPolicy: "never",
      sandbox: "workspace-write",
    });
    expect(
      rpc.calls.find((call) => call.method === "turn/start")?.params.input[0]
        .text,
    ).toContain("Goal mode is active");
  });
  it("streams without nesting another agent loop, persists a resume binding and sends only new user input", async () => {
    const rpc = new FixtureRpc();
    let binding: ThreadBinding | undefined;
    const runtime = new CodexRuntime(
      {
        connect: async () => rpc,
        load: async () => binding,
        save: async (_, next) => {
          binding = next;
        },
        approve: async () => false,
      },
      selection,
    );
    expect((await collect(runtime)).map((e) => e.type)).toEqual([
      "text-delta",
      "completed",
    ]);
    expect(binding).toMatchObject({
      threadId: "thread-1",
      lastMessageId: "user-1",
      lastTurnId: "turn-1",
    });
    expect(rpc.closed).toBe(true);
    const second = new FixtureRpc();
    const resumed = new CodexRuntime(
      {
        historyInputBudget: 32_768,
        connect: async () => second,
        load: async () => binding,
        save: async (_, next) => {
          binding = next;
        },
        approve: async () => false,
      },
      selection,
    );
    await collect(resumed, {
      ...request,
      messages: [
        ...request.messages,
        { ...request.messages[0]!, id: "user-2", content: "next" },
      ],
    });
    expect(second.calls[0]?.method).toBe("thread/resume");
    expect(
      second.calls.find((c) => c.method === "turn/start")?.params.input[0].text,
    ).toBe("next");
  });
  it.each([
    { route: "new", methods: ["thread/start", "turn/start"] },
    { route: "resume", methods: ["thread/resume", "turn/start"] },
    {
      route: "missing",
      methods: ["thread/resume", "thread/start", "turn/start"],
    },
  ])(
    "budgets history from Claude on the $route Codex thread path",
    async ({ route, methods }) => {
      const rpc = new FixtureRpc();
      rpc.missingThread = route === "missing";
      const anchor = { ...request.messages[0]!, content: "Earlier Codex task" };
      const current = "Continue in Codex.\nKeep the current request intact.";
      const image = { mimeType: "image/png", data: "aW1hZ2U=" } as const;
      const input: ModelRequest = {
        ...request,
        messages: [
          anchor,
          { ...anchor, id: "foreign-task", content: "Task requested in Claude" },
          {
            id: "large-result",
            role: "tool",
            content:
              "Oversized Claude log\n" +
              '诊断记录 with quoted "text"\n'.repeat(28_000),
            createdAt: "now",
          },
          {
            id: "foreign-reply",
            role: "assistant",
            content: "Claude identified the remaining issue",
            createdAt: "now",
          },
          {
            id: "recent-result",
            role: "tool",
            content: "Focused check found one failing assertion",
            createdAt: "now",
          },
          { ...anchor, id: "current", content: current, images: [image] },
        ],
      };
      const binding = {
        threadId: "thread-1",
        ...harnessTurnInput({ ...request, messages: [anchor] }).checkpoint,
      };
      const runtime = new CodexRuntime(
        {
          historyInputBudget: 32_768,
          connect: async () => rpc,
          load: async () => (route === "new" ? undefined : binding),
          save: async () => {},
          approve: async () => false,
        },
        selection,
      );

      await collect(runtime, input);

      expect(rpc.calls.map(({ method }) => method)).toEqual(methods);
      const [prompt, attachment] = rpc.calls.at(-1)?.params.input;
      expect(prompt.text).toContain("Task requested in Claude");
      expect(prompt.text).toContain("Claude identified the remaining issue");
      expect(prompt.text).toContain("Focused check found one failing assertion");
      expect(prompt.text.includes(anchor.content)).toBe(route !== "resume");
      expect(prompt.text.includes("Oversized Claude log")).toBe(false);
      expect(prompt.text.endsWith(current)).toBe(true);
      expect(attachment).toEqual({
        type: "image",
        url: `data:${image.mimeType};base64,${image.data}`,
      });
    },
  );
  it("matches a native approval to its tool row and preserves its refusal", async () => {
    const rpc = new FixtureRpc();
    rpc.mode = "approval";
    const approve = vi.fn(async () => false);
    const runtime = new CodexRuntime(
      { connect: async () => rpc, load: async () => undefined, save: async () => {}, approve },
      selection,
    );
    const events = runtime.run(request);
    expect(await events[Symbol.asyncIterator]().next()).toMatchObject({
      value: { type: "external-tool", id: "shell", name: "commandExecution", status: "running" },
    });
    expect(approve).not.toHaveBeenCalled();
    const remaining = [];
    for await (const event of events) remaining.push(event);
    expect(approve).toHaveBeenCalledWith(
      expect.objectContaining({ itemId: "shell", command: "test" }),
      { ...request, signal: expect.any(AbortSignal) },
      { id: "run:shell", name: "cli.commandExecution" },
    );
    expect(rpc.replies).toEqual([{ id: 7, result: { decision: "decline" } }]);
    expect(remaining).toContainEqual(expect.objectContaining({
      type: "external-tool", id: "shell", status: "failed", commandOutcome: { approvalDeclined: true },
    }));
  });
  it("projects Codex reasoning and tool lifecycle into the conversation stream", async () => {
    const rpc = new FixtureRpc();
    rpc.mode = "process";
    const events = await collect(
      new CodexRuntime(
        {
          connect: async () => rpc,
          load: async () => undefined,
          save: async () => {},
          approve: async () => false,
        },
        selection,
      ),
    );
    expect(events).toEqual([
      {
        type: "activity-message",
        id: "intro",
        order: 0,
        kind: "commentary",
        text: "Inspecting",
        done: false,
      },
      {
        type: "activity-message",
        id: "intro",
        order: 0,
        kind: "commentary",
        text: "Inspecting",
        done: true,
      },
      {
        type: "activity-message",
        id: "reason-1",
        order: 1,
        kind: "reasoning",
        text: "",
        done: false,
      },
      {
        type: "activity-message",
        id: "reason-1",
        order: 1,
        kind: "reasoning",
        text: "Thinking",
        done: false,
      },
      {
        type: "external-tool",
        id: "cmd-1",
        order: 2,
        name: "commandExecution",
        executionOrigin: "codex-native",
        input: { command: "pwd", displayCommand: "pwd" },
        status: "running",
        output: "",
      },
      { type: "external-tool-output", id: "cmd-1", delta: "D:/\r\n" },
      {
        type: "activity-message",
        id: "reason-1",
        order: 1,
        kind: "reasoning",
        text: "Thinking\n\nNext part",
        done: true,
      },
      {
        type: "external-tool",
        id: "cmd-1",
        order: 2,
        name: "commandExecution",
        executionOrigin: "codex-native",
        input: { command: "pwd", displayCommand: "pwd" },
        status: "completed",
        output: "D:/yomni",
        commandOutcome: { exitCode: 0, durationMs: 375 },
      },
      { type: "message-phase", phase: "final_answer" },
      { type: "text-delta", text: "answer" },
      {
        type: "context-usage", phase: "end", inputTokens: 120, inputBudget: 1000,
        usage: { inputTokens: 120, outputTokens: 15, reasoningTokens: 0 },
      },
      {
        type: "completed",
        usage: { inputTokens: 220, outputTokens: 40, reasoningTokens: 9 },
      },
    ]);
  });
  it("retries a transient Codex writer conflict when resuming the next turn", async () => {
    const rpc = new FixtureRpc();
    rpc.writerConflicts = 2;
    await collect(
      new CodexRuntime(
        {
          connect: async () => rpc,
          load: async () => ({ threadId: "thread-1", lastMessageId: "user-0" }),
          save: async () => {},
          approve: async () => false,
        },
        selection,
      ),
      {
        ...request,
        messages: [
          { ...request.messages[0]!, id: "user-0" },
          request.messages[0]!,
        ],
      },
    );
    expect(
      rpc.calls.filter((call) => call.method === "thread/resume"),
    ).toHaveLength(3);
    expect(
      rpc.calls.filter((call) => call.method === "turn/start"),
    ).toHaveLength(1);
  });
  it("rejects a disconnected stream and closes resources", async () => {
    const rpc = new FixtureRpc();
    rpc.mode = "disconnect";
    await expect(
      collect(
        new CodexRuntime(
          {
            connect: async () => rpc,
            load: async () => undefined,
            save: async () => {},
            approve: async () => false,
          },
          selection,
        ),
      ),
    ).rejects.toThrow("lost connection");
    expect(rpc.closed).toBe(true);
  });
  it("interrupts a running turn on cancellation", async () => {
    const rpc = new FixtureRpc();
    rpc.mode = "wait";
    const controller = new AbortController();
    const running = collect(
      new CodexRuntime(
        {
          connect: async () => rpc,
          load: async () => undefined,
          save: async () => {},
          approve: async () => false,
        },
        selection,
      ),
      { ...request, signal: controller.signal },
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    await expect(running).rejects.toThrow();
    expect(rpc.calls.some((call) => call.method === "turn/interrupt")).toBe(
      true,
    );
    expect(rpc.closed).toBe(true);
  });
});

it("keeps Codex web targets without inventing search results", () => {
  const web = { id: "news", type: "webSearch", query: "news" };
  expect(codexTool("item/completed", { item: web })).toMatchObject({
    input: { query: "news" }, output: "",
  });
  const action = { type: "search", queries: ["news", "forecast"] };
  expect(codexTool("item/completed", { item: { ...web, action } })?.input)
    .toEqual({ ...action, query: "news" });
  const open = { type: "findInPage", url: "https://example.org", pattern: "weather" };
  expect(codexTool("item/completed", { item: { ...web, action: open } })?.input)
    .toMatchObject(open);
});

describe("Codex permission receipts", () => {
  const privateRoot = "private-root";
  const workspace = { type: "workspaceWrite", writableRoots: [privateRoot] };
  it.each([
    { name: "requested policy", reply: { approvalPolicy: "on-request", approvalsReviewer: "user", sandbox: workspace }, changes: [] },
    { name: "legacy workspace", reply: { approval_policy: "on-request", approvals_reviewer: "user", sandbox: "workspace-write" }, changes: [] },
    { name: "read-only", reply: { approval_policy: "on-request", approvals_reviewer: "user", sandbox: { type: "readOnly" } },
      changes: ["ask.sandbox.workspace-write.read-only"] },
    { name: "auto review", reply: { approvalPolicy: "on-request", approvalsReviewer: "auto_review", sandbox: workspace },
      changes: ["auto.reviewer.user.auto-review"] },
    { name: "unrestricted", reply: { approvalPolicy: "never", approvalsReviewer: "user", sandbox: "danger-full-access" },
      changes: ["full-access.approval.on-request.never", "full-access.sandbox.workspace-write.danger-full-access"] },
    { name: "partial", reply: { sandbox: { type: "readOnly" } }, changes: ["sandbox.workspace-write.read-only"] },
    { name: "unrecognized", reply: { approvalPolicy: privateRoot, approvalsReviewer: privateRoot, sandbox: { type: privateRoot } }, changes: [] },
    { name: "absent", reply: {}, changes: [] },
  ])("compares the $name reply without altering the requested policy or repeating a prompt", async ({ reply, changes }) => {
    const rpc = new FixtureRpc();
    rpc.permissionReply = reply;
    const diagnostic = vi.fn();
    const saved: ThreadBinding[] = [];
    const runtime = new CodexRuntime({
      connect: async () => rpc, load: async () => undefined,
      save: async (_, value) => { saved.push(value); }, approve: async () => false, diagnostic,
    }, selection);
    const events = await collect(runtime);
    expect(diagnostic.mock.calls).toEqual(changes.map(change => [
      { operation: "cli.codex.policy.start." + change, level: "warn", code: "CONFLICT" }, request.sessionId,
    ]));
    expect(rpc.calls.map(c => c.method)).toEqual(["thread/start", "turn/start"]);
    expect(rpc.calls[0]?.params).toMatchObject({ approvalPolicy: "on-request", approvalsReviewer: "user", sandbox: "workspace-write" });
    expect(saved.at(-1)?.codexApproval).toBe("on-request");
    expect(saved.at(-1)?.pending).toBeUndefined();
    expect(JSON.stringify([saved, events, diagnostic.mock.calls])).not.toContain(privateRoot);
  });

  it.each([true, false])("reports only the actual thread used on resume (original missing %s)", async missing => {
    const rpc = new FixtureRpc();
    rpc.missingThread = missing;
    rpc.permissionReply = { approvalPolicy: "on-request", approvalsReviewer: "user", sandbox: "workspace-write" };
    const diagnostic = vi.fn();
    const stored = { threadId: "thread-1", ...harnessTurnInput(request).checkpoint };
    const runtime = new CodexRuntime({
      connect: async () => rpc, load: async () => stored, save: async () => {},
      approve: async () => false, approvalMode: () => "full", diagnostic,
    }, selection);
    await collect(runtime, { ...request, messages: [...request.messages, { ...request.messages[0]!, id: "second", content: "next" }] });
    const phase = missing ? "start" : "resume";
    expect(diagnostic).toHaveBeenCalledExactlyOnceWith({
      operation: "cli.codex.policy." + phase + ".approval.never.on-request", level: "warn", code: "CONFLICT",
    }, request.sessionId);
    expect(rpc.calls.filter(call => call.method === "turn/start")).toHaveLength(1);
  });
});
