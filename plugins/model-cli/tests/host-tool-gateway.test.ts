import type {
  AgentEvent,
  ModelRequest,
  RunId,
  SessionId,
} from "@yomni/contracts";
import type { ToolSetupRequiredResult } from "@yomni/contracts/tool-provider";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { CodexRpc } from "../src/adapters/codex-rpc";
import { HostToolGateway } from "../src/protocols/host-tool-gateway";
import { CodexQuestions } from "../src/protocols/codex-questions";

const setup = {
  error: "Sign in before running this tool.",
  code: "TOOL_SETUP_REQUIRED",
  toolSetup: { kind: "sign-in", page: "instance:connector-1" },
} satisfies ToolSetupRequiredResult;
const provenance = {
  tool: "web_search",
  owner: "example.search",
  version: "1.0.0",
};

it("retires only the resolved Codex question, persists both outcomes and preserves numeric versus string IDs", async () => {
  const request: ModelRequest = {
    signal:AbortSignal.timeout(4000), sessionId:"session" as SessionId, runId:"run" as RunId, tools:[], messages:[],
  };
  const calls: AbortSignal[] = [];
  const gateway = new HostToolGateway(request, {
    definitions: () => [{id:"ask_user_question",title:"Ask",description:"Ask",inputSchema:{type:"object"},requiredPermissions:[]}],
    title: name => name, completedCall: () => undefined,
    async execute(_call, {signal}) {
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
        questions:[{id:"db",question:"Database",options:[{label:"one"},{label:"two"}]}],
      } }, "thread", "turn");
    }
    await vi.waitFor(() => expect(calls).toHaveLength(1));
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
    expect(request.signal.aborted).toBe(false);
  } finally { gateway.close(); }
});

it.each(["before execution","during execution","on disconnect"])("persists a native question withdrawn %s",async stage=>{
  const request:ModelRequest={
    signal:AbortSignal.timeout(2500), sessionId:"s" as SessionId,runId:"r" as RunId,tools:[],messages:[],
  };
  let running!:()=>void;
  const started=new Promise<void>(resolve=>{running=resolve;});
  let release!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve;});
  const execute=vi.fn(async()=>{running();await held;return "late answer";});
  const gateway=new HostToolGateway(request,{
    definitions:()=>[{id:"ask_user_question",title:"Ask",description:"Ask",inputSchema:{type:"object"},requiredPermissions:[]}],
    title:name=>name,completedCall:()=>undefined,execute,
  });
  const controller=new AbortController();
  const run=async function* ():AsyncGenerator<AgentEvent>{
    void gateway.questionHandler()!("key",[{id:"q1",question:"City?",multiSelect:false,options:[]}],
      controller.signal).catch(()=>undefined);
    await started;
    controller.abort();
    if(stage==="on disconnect")throw new Error("CLI disconnected");
    yield {type:"completed"};
  };
  const stream=run();
  const events:AgentEvent[]=[];
  try {
    const drain=async()=>{
      for await(const event of gateway.merge(()=>stream.next())){
        events.push(event);
        if(stage==="before execution" && event.type==="tool-round-prepared")running();
      }
    };
    if(stage==="on disconnect")await expect(drain()).rejects.toThrow("CLI disconnected");
    else await drain();
    expect(events.map(e=>e.type)).toEqual(["tool-round-prepared","tool-started","tool-finished","messages",
      ...(stage==="on disconnect"?[]:["completed"])]);
    expect(execute).toHaveBeenCalledTimes(stage==="before execution"?0:1);
    expect(events[2]).toMatchObject({message:{content:"The question was withdrawn."}});
  }finally{release();gateway.close();}
});

const reviewedImage = {id:"3cd4024d-f89d-47da-ac52-ae99a33dfb53", name:"review.png",mimeType:"image/png",size:2};
const outcomes = [
  { scenario:"question screenshot", toolContent: JSON.stringify({responses:[{questionId:"layout",attachments:[reviewedImage]}]}), attachment:reviewedImage, trusted:true, isError:undefined },
  {
    scenario: "success",
    toolContent: "Search result",
    trusted: false,
    isError: undefined,
  },
  {
    scenario: "requires setup",
    toolContent: JSON.stringify(setup),
    trusted: true,
    isError: true,
  },
  {
    scenario: "setup without provenance",
    toolContent: JSON.stringify(setup),
    trusted: false,
    isError: undefined,
  },
  {
    scenario: "setup with an invalid locator",
    toolContent: JSON.stringify({
      ...setup,
      toolSetup: { ...setup.toolSetup, page: "https://example.invalid" },
    }),
    trusted: true,
    isError: undefined,
  },
];

it.each(outcomes)(
  "authorizes discovery and checkpoints a single scoped result for $scenario",
  exerciseHostToolGateway,
);

async function exerciseHostToolGateway({
  toolContent,
  attachment,
  trusted,
  isError,
}: (typeof outcomes)[number]) {
  const request: ModelRequest = {
    signal: AbortSignal.timeout(5000),
    sessionId: "session" as SessionId,
    runId: "run" as RunId,
    projectId: "test-project",
    tools: [],
    messages: [
      { id: "user", role: "user", content: "Search this", createdAt: "" },
    ],
  };
  const execute = vi.fn(async () => toolContent);
  let enabled = true;
  const gateway = new HostToolGateway(request, {
    definitions: () =>
      enabled
        ? [
            {
              id: "web_search",
              title: "Web search",
              description: "Search the web",
              inputSchema: { type: "object" },
              requiredPermissions: [],
            },
          ]
        : [],
    execute,
    title: (name) => name,
    completedCall: () => (trusted ? { toolProvenance: provenance, ...(attachment ? {attachments:[attachment]}:{}) } : undefined),
  }, undefined, async id => {expect(id).toBe(reviewedImage.id); return {mimeType:"image/png",data:"AQI="};});
  const { url, token } = await gateway.open();
  const send = (
    id: number,
    method: string,
    params = {},
    authorization = `Bearer ${token}`,
  ) =>
    fetch(url, {
      method: "POST",
      headers: {
        authorization,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
  let finishNative!: (event: IteratorResult<AgentEvent>) => void;
  const native = new Promise<IteratorResult<AgentEvent>>((resolve) => {
    finishNative = resolve;
  });
  const events = gateway.merge(() => native)[Symbol.asyncIterator]();
  try {
    expect((await send(1, "tools/list", {}, "Bearer other-run")).status).toBe(
      401,
    );
    expect(await (await send(1, "tools/list")).json()).toMatchObject({
      result: {
        tools: [{ name: "web_search", inputSchema: { type: "object" } }],
      },
    });
    const params = { name: "web_search", arguments: { query: "hello" } };
    const reply = send(2, "tools/call", params);
    const retry = send(2, "tools/call", params);
    expect((await events.next()).value).toMatchObject({
      type: "tool-round-prepared",
      preserveDraft: true,
      assistant: {
        toolCalls: [{ name: "web_search", executionOrigin: "yomni-plugin" }],
      },
    });
    expect((await events.next()).value).toMatchObject({
      type: "tool-started",
    });
    expect(execute).not.toHaveBeenCalled();
    expect((await events.next()).value).toMatchObject({
      type: "tool-finished",
      message: {
        content: toolContent,
        ...(trusted ? { toolProvenance: provenance } : {}),
      },
    });
    expect((await events.next()).value).toMatchObject({
      type: "messages",
      preserveDraft: true,
      messages: [{ toolCalls: [{ executionOrigin: "yomni-plugin" }] }, {}],
    });
    finishNative({ done: true, value: undefined });
    expect((await events.next()).done).toBe(true);
    for (const response of await Promise.all([reply, retry])) {
      const body = await response.json();
      expect(body).toMatchObject({
        result: { content: [{ text: toolContent }, ...(attachment ? [{type:"image",data:"AQI=",mimeType:"image/png"}] : [])] },
      });
      expect(body.result.isError).toBe(isError);
    }
    expect(execute).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        name: "web_search",
        input: { query: "hello" },
      }),
      expect.objectContaining({
        sessionId: request.sessionId,
        runId: request.runId,
        projectId: request.projectId,
        userMessage: { id: "user", text: "Search this" },
      }),
      undefined,
      undefined,
    );
    enabled = false;
    expect(await (await send(3, "tools/list")).json()).toMatchObject({
      result: { tools: [] },
    });
    expect(await (await send(4, "tools/call", params)).json()).toMatchObject({
      result: { isError: true },
    });
    expect(execute).toHaveBeenCalledTimes(1);
  } finally {
    gateway.close();
    await events.return?.();
  }
}

const codex = process.env.YOMNI_TEST_CODEX_BINARY;
it.runIf(codex)(
  "registers the host search tool with the real Codex app-server",
  async () => {
    const home = await mkdtemp(join(tmpdir(), "yomni-codex-mcp-"));
    const gateway = new HostToolGateway(
      {
        sessionId: "session" as SessionId,
        runId: "run" as RunId,
        tools: [],
        messages: [],
        signal: AbortSignal.timeout(20_000),
      },
      {
        definitions: () => [
          {
            id: "web_search",
            title: "Web search",
            description: "Search provider",
            inputSchema: { type: "object" },
            requiredPermissions: [],
          },
        ],
        execute: async () => "",
        title: (id) => id,
        completedCall: () => undefined,
      },
    );
    let rpc: CodexRpc | undefined;
    try {
      const endpoint = await gateway.open();
      rpc = new CodexRpc(codex!, home, home, undefined, endpoint);
      await rpc.initialize();
      const response = await rpc.request("mcpServerStatus/list", {
        serverName: "yomni",
        detail: "toolsAndAuthOnly",
      });
      expect(response).toMatchObject({
        data: [
          { name: "yomni", tools: { web_search: { name: "web_search" } } },
        ],
      });
    } finally {
      rpc?.close();
      await rpc?.waitForExit();
      gateway.close();
      await rm(home, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 200,
      });
    }
  },
  30_000,
);
