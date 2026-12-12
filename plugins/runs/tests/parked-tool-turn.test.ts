import { expect, it, vi } from "vitest";
import type {
  AgentEvent,
  ModelRequest,
  RunId,
  SessionId,
} from "@yomni/contracts";
import type {
  PersistedToolWait,
  RunSessionSnapshot,
} from "@yomni/contracts/run-state";
import { restoreParkedToolTurn } from "../src/parked-tool-turn";
import { RunService } from "../src/run-service";
import { SessionEventJournal } from "@yomni/plugin-sdk/session-event-journal";
import type { ConversationService } from "../src/conversation-service";
import type { ModelProfileService } from "../src/model-profile-service";
import type { RunToolExecutors } from "../src/run-tool-executors";
import type { ChatMessage, ToolContext } from "../src/domain";

function fixture(kind: PersistedToolWait["kind"] = "approval") {
  const sessionId = "session" as SessionId;
  const runId = "run" as RunId;
  const call = {
    id: "waiting",
    name: kind === "approval" ? "filesystem_create" : "ask_user_question",
    input: {},
  };
  const wait: PersistedToolWait = {
    source: "example.approvals",
    toolOwner: "example.filesystem",
    sessionId,
    runId,
    callId: call.id,
    kind,
    tool: call.name,
    fingerprint: "a".repeat(64),
  };
  const now = new Date().toISOString();
  const saved = {
    id: "saved",
    role: "tool" as const,
    toolCallId: "done",
    content: "Saved",
    createdAt: now,
  };
  const state: RunSessionSnapshot = {
    version: 1,
    sessionId,
    revision: 1,
    updatedAt: now,
    data: {
      pendingInputs: [],
      pendingObservations: [],
      run: {
        version: 1,
        runId,
        status: "running",
        phase: "tool",
        startedAt: now,
        updatedAt: now,
        recoverableInvocation: {
          selection: {
            profileId: "profile",
            model: "model",
            reasoningEffort: "none",
          },
        },
      },
      toolWait: wait,
      toolExecution: {
        version: 1,
        runId,
        dispatched: [saved.toolCallId, call.id],
        results: [saved],
        assistant: {
          id: "assistant",
          role: "assistant",
          content: "",
          createdAt: now,
          toolCalls: [{ id: "done", name: "completed_tool", input: {} }, call],
        },
      },
    },
  };
  const context = { sessionId, runId, signal: new AbortController().signal };
  const projection = { accept: vi.fn(async (_event: AgentEvent) => false) };
  const tools = {
    execute: vi.fn(async () => "New result"),
    completedCall: vi.fn(() => undefined),
  };
  return { state, context, projection, tools, call, wait, saved };
}

it("allows only the pre-effect call and saves prior results in model order after an explicit decision", async () => {
  const f = fixture();
  let finish!: (result: string) => void;
  f.tools.execute.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const lookup = async (): Promise<RunSessionSnapshot> => ({
    ...f.state,
    data: {
      ...f.state.data,
      toolWait: { ...f.wait, decision: { type: "allow" } },
    },
  });
  const pending = restoreParkedToolTurn(
    f.state,
    f.context,
    lookup,
    f.tools,
    f.projection,
  );
  expect(f.tools.execute).toHaveBeenCalledExactlyOnceWith(f.call, f.context);
  expect(f.projection.accept).not.toHaveBeenCalled();
  finish("Applied once");
  const messages = await pending;
  expect(messages.slice(1)).toEqual([
    f.saved,
    expect.objectContaining({ toolCallId: f.call.id, content: "Applied once" }),
  ]);
  expect(f.projection.accept.mock.calls.map(([event]) => event.type)).toEqual([
    "tool-finished",
    "messages",
  ]);
});

it("never calls the provider again for a durable answer or an approval with unknown effects", async () => {
  const f = fixture("question");
  const answered = {
    ...f.state,
    data: {
      ...f.state.data,
      toolWait: {
        ...f.wait,
        decision: {
          type: "answer" as const,
          answer: { answered: true, response: "Blue" },
          attachments: [{id:"b58de834-436f-4e30-a4ae-8dd412c75332",name:"blue.png",mimeType:"image/png",size:2}],
        },
      },
    },
  };
  const messages = await restoreParkedToolTurn(
    answered,
    f.context,
    async () => answered,
    f.tools,
    f.projection,
  );
  expect(messages.at(-1)?.attachments).toEqual(answered.data.toolWait.decision.attachments);
  expect(JSON.parse(messages.at(-1)!.content)).toEqual({
    answered: true,
    response: "Blue",
  });
  expect(f.tools.execute).not.toHaveBeenCalled();

  const g = fixture();
  const approved = {
    ...g.state,
    data: {
      ...g.state.data,
      toolWait: { ...g.wait, decision: { type: "allow" as const } },
    },
  };
  await expect(
    restoreParkedToolTurn(
      approved,
      g.context,
      async () => approved,
      g.tools,
      g.projection,
    ),
  ).rejects.toThrow("could not be restored");
  expect(g.tools.execute).not.toHaveBeenCalled();
  expect(g.projection.accept).not.toHaveBeenCalled();
});

it("leaves the checkpoint for inspection if the source stops without a matching decision", async () => {
  const f = fixture();
  await expect(
    restoreParkedToolTurn(
      f.state,
      f.context,
      async () => f.state,
      f.tools,
      f.projection,
    ),
  ).rejects.toThrow("could not be restored");
  expect(f.projection.accept).not.toHaveBeenCalled();
});

it("gracefully stops a reopened wait without executing or settling it, then continues the original run after approval", async () => {
  const f = fixture();
  const initialRun = { ...f.state.data.run!, startMessageId: "start" };
  let state: RunSessionSnapshot = {
    ...f.state,
    data: { ...f.state.data, run: initialRun },
  };
  const messages: ChatMessage[] = [
    {
      id: "start",
      role: "user",
      content: "Create a file",
      createdAt: state.updatedAt,
    },
  ];
  const finishRun = vi.fn(async () => {});
  const conversations = {
    get: async () => ({
      id: state.sessionId,
      run: state.data.run,
      messages: [...messages],
      toolExecution: state.data.toolExecution,
    }),
    updateRun: vi.fn(async () => {}),
    finishRun,
    appendToolTurn: async (_id: string, entries: readonly ChatMessage[]) => {
      messages.push(...entries);
    },
    saveToolExecution: vi.fn(async () => {}),
    updateRunDraft: vi.fn(async () => {}),
  } as unknown as ConversationService;
  const profiles = {
    resolve: async () => ({
      enabled: true,
      models: ["model"],
      defaultModel: "model",
      protocol: "openai",
    }),
  } as unknown as ModelProfileService;
  const read = async () => state;
  let approve: (() => void) | undefined;
  const providerEffect = vi.fn();
  const calls = vi.fn(
    (_call, context: ToolContext) =>
      new Promise<string>((resolve, reject) => {
        context.signal.addEventListener(
          "abort",
          () => reject(context.signal.reason),
          { once: true },
        );
        approve = () => {
          state = {
            ...state,
            data: {
              ...state.data,
              toolWait: { ...f.wait, decision: { type: "allow" } },
            },
          };
          providerEffect();
          resolve("Applied");
        };
      }),
  );
  const tools = {
    open: async () => {},
    closeRun: async () => {},
    execute: calls,
    completedCall: () => undefined,
  } as unknown as RunToolExecutors;
  const modelInputs: (readonly ChatMessage[])[] = [];
  const model = vi.fn(async function* (input: ModelRequest) {
    modelInputs.push(input.messages);
    yield { type: "text-delta" as const, text: "Done" };
    yield { type: "completed" as const };
  });
  const makeRun = () => {
    const journal = new SessionEventJournal({
      list: async () => [],
      append: async () => {},
      appendBatch: async () => {},
    });
    const run = new RunService(
      conversations,
      profiles,
      journal,
      () => {},
      () => ({ async *stream() {} }),
      tools,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => ({ run: model }),
    );
    run.preserveToolWaits(read, () => true);
    return run;
  };
  const first = makeRun();
  await first.reopenToolWait(state, read, () => true);
  await vi.waitFor(() => expect(calls).toHaveBeenCalledTimes(1));
  expect(model).not.toHaveBeenCalled();
  await first.close();
  expect(finishRun).not.toHaveBeenCalled();
  expect(providerEffect).not.toHaveBeenCalled();
  expect(messages.map((message) => message.id)).toEqual(["start"]);

  const second = makeRun();
  await second.reopenToolWait(state, read, () => true);
  await vi.waitFor(() => expect(calls).toHaveBeenCalledTimes(2));
  expect(model).not.toHaveBeenCalled();
  approve!();
  await vi.waitFor(() => expect(finishRun).toHaveBeenCalledOnce());
  expect(providerEffect).toHaveBeenCalledOnce();
  expect(modelInputs[0]?.map((message) => message.content)).toEqual([
    "Create a file",
    "",
    "Saved",
    "Applied",
  ]);
  expect(finishRun.mock.calls[0]?.slice(0, 4)).toEqual([
    state.sessionId,
    undefined,
    initialRun.runId,
    "completed",
  ]);
  await second.close();
});
