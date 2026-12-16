import type { AgentEvent, ModelRequest, RunId, SessionId } from "@yomni/contracts";
import { expect, it, vi } from "vitest";
import { HostToolGateway } from "../src/protocols/host-tool-gateway";
import { CodexQuestions } from "../src/protocols/codex-questions";

it("retires only the resolved Codex question, persists both outcomes and preserves numeric versus string IDs", async () => {
  const request: ModelRequest = {
    signal:AbortSignal.timeout(4000), sessionId:"session" as SessionId, runId:"run" as RunId, tools:[], messages:[],
  };
  const titles: unknown[] = [];
  const calls: AbortSignal[] = [];
  const gateway = new HostToolGateway(request, {
    definitions: () => [{id:"ask_user_question",title:"Ask",description:"Ask",inputSchema:{type:"object"},requiredPermissions:[]}],
    title: name => name, completedCall: () => undefined,
    async execute(call, {signal}) {
      titles.push(call.input);
      calls.push(signal);
      if (calls.length === 1) {
        await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), {once:true}));
        signal.throwIfAborted();
      }
      return JSON.stringify({ answered:true,cancelled:false,responses:[
        { questionId:"q1",selectedIds:["o2"],otherText:"",skipped:false },
      ] });
    },
  });
  const replies: unknown[] = [];
  const questions = new CodexQuestions({
    request: async () => { throw new Error("unexpected"); }, notify: () => {}, close: () => {},
    subscribe: () => () => {}, reply: (id,result) => replies.push({id,result}), reject: vi.fn(),
  }, request.signal, gateway.questionHandler());
  const run = async function* (): AsyncGenerator<AgentEvent> {
    for (const id of [1,"1"]) {
      questions.handle({ id,method:"item/tool/requestUserInput",params:{
        itemId:"call"+id,threadId:"thread",turnId:"turn",isBlocking:false,
        questions:[{id:"db",question:id === 1 ? "SQLite or Postgres?" : "Which port?",options:[{label:"one"},{label:"two"}]}],
      } }, "thread", "turn");
    }
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(titles).toMatchObject([{ questions: [{ title: "SQLite or Postgres?" }] }]);
    questions.receive({method:"item/completed",params:{threadId:"thread",turnId:"turn",
      item:{type:"commandExecution",id:"other",command:"list"}}}, "thread", "turn");
    expect(calls[0]?.aborted).toBe(false);
    expect(titles).toMatchObject([{ questions: [{ title: "SQLite or Postgres?" }] }]);
    questions.receive({method:"serverRequest/resolved",params:{threadId:"thread",requestId:1}}, "thread", "turn");
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    questions.close();
    yield { type:"completed" };
  };
  const stream = run();
  const events = [];
  try {
    for await (const event of gateway.merge(() => stream.next())) events.push(event.type);
    const one = ["tool-round-prepared","tool-started","tool-finished","messages"];
    expect(events).toEqual([...one,...one,"completed"]);
    expect(replies).toEqual([{id:"1",result:{answers:{db:{answers:["two"]}}}}]);
    expect(calls.map(signal => signal.aborted)).toEqual([true,false]);
    expect(titles).toMatchObject([
      { questions: [{ title: "SQLite or Postgres?" }] },
      { questions: [{ title: "Which port?" }] },
    ]);
    expect(request.signal.aborted).toBe(false);
  } finally { gateway.close(); }
});
