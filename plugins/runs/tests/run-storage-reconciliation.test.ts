import { expect, it, vi } from "vitest";
import { RUN_SAVE_MESSAGES } from "@yomni/contracts";
import { ToolExecutor, ToolRegistry } from "@yomni/tool-runtime";
import type {
  ChatMessage,
  DiagnosticEvent,
  RunEvent,
  SessionEvent,
  SessionId,
} from "@yomni/contracts";
import { SessionEventJournal, type SessionEventStore } from "@yomni/agent-host";
import { type ModelAdapter } from "@yomni/contracts";
import { conversationOwner } from "../../../tools/test-fixtures/conversation-owner";
import type {
  PrepareRunCommit,
  RunSessionCommit,
} from "@yomni/contracts/run-state";
import { RunSubmissions } from "../src/run-submissions";
import { createRunComponent } from "./fixtures/run-component";
import { RunSubmissions } from "../src/run-submissions";

const firstId = "00000000-0000-0000-0000-000000000011" as SessionId;
const secondId = "00000000-0000-0000-0000-000000000012" as SessionId;

function modelProfiles() {
  return {
    async resolve() {
      return {
        id: "profile",
        enabled: true,
        protocol: "openai-chat",
        baseUrl: "https://fixture.invalid",
        models: ["fixture"],
      };
    },
  } as never;
}

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Timed out waiting for run event");
}

it("recovers a long conversation with an image without repeating the tool or reply", async () => {
  const createdAt = new Date().toISOString();
  const diagnostics: DiagnosticEvent[] = [];
  const events: RunEvent[] = [];
  const messages = Array.from(
    { length: 120 },
    (_, i): ChatMessage => ({
      id: `history-${i}`,
      role: i % 2 ? "assistant" : "user",
      content: "sample ".repeat(256),
      createdAt,
    }),
  );
  const image = {
    mimeType: "image/png",
    data: Buffer.alloc(480_000, 42).toString("base64"),
  };
  let imageFault = true;
  let resultFault = true;
  let terminalFault = true;
  const owner = await conversationOwner({
    seed: [
      {
        id: firstId,
        projectId: "project",
        title: "fixture",
        createdAt,
        updatedAt: createdAt,
        messages,
      },
    ],
    faults: {
      runCommit: async (input, perform) => {
        const value = await perform();
        if (
          resultFault &&
          (input as RunSessionCommit).data.toolExecution?.results[0]?.images
            ?.length
        ) {
          resultFault = false;
          throw Object.assign(new Error("private tool receipt"), {
            code: "ETIMEDOUT",
          });
        }
        return value;
      },
      runPrepare: async (input, perform) => {
        const value = input as PrepareRunCommit;
        if (
          imageFault &&
          value.recordCommit.appendMessages?.some((m) => m.role === "tool")
        ) {
          imageFault = false;
          throw Object.assign(new Error("private studio.png"), {
            code: "EBUSY",
          });
        }
        if (terminalFault && value.next.run?.status === "completed") {
          terminalFault = false;
          await perform();
          throw Object.assign(new Error("private path"), { code: "ETIMEDOUT" });
        }
        return perform();
      },
    },
  });
  const registry = new ToolRegistry();
  const execute = vi.fn(async () => ({ result: "preview", images: [image] }));
  registry.register("test.owner", {
    definition: {
      id: "preview_image",
      title: "Preview",
      description: "Preview",
      inputSchema: { type: "object" },
      requiredPermissions: [],
    },
    execute,
  });
  let calls = 0;
  const args: Parameters<typeof createRunComponent> = [
    owner.conversations,
    modelProfiles(),
    new SessionEventJournal(owner.runs.journal),
    (event) => events.push(event),
    () => ({
      async *stream() {
        if (calls++ === 0)
          yield {
            type: "tool-call",
            id: "preview",
            name: "preview_image",
            input: {},
          };
        else yield { type: "text-delta", text: "saved answer" };
        yield { type: "completed" };
      },
    }),
    new ToolExecutor(registry, async () => true, new Set()),
  ];
  args[20] = (event) => diagnostics.push(event);
  const service = createRunComponent(...args);
  await service.start({
    sessionId: firstId,
    projectId: "project",
    content: "preview",
    selection: {
      profileId: "profile",
      model: "fixture",
      reasoningEffort: "none",
    },
  });
  await vi.waitFor(
    () =>
      expect(
        events.some(
          (e) => e.type === "run.completed" || e.type === "run.failed",
        ),
      ).toBe(true),
    { timeout: 12_000 },
  );
  expect(
    events.filter((e) => e.type === "run.failed").map((e) => e.message),
  ).toEqual([]);
  expect(execute).toHaveBeenCalledOnce();
  expect(calls).toBe(2);
  expect(diagnostics.map((e) => [e.operation, e.code, e.attempt])).toEqual([
    ["run.save.result.image", "ETIMEDOUT", 1],
    ["run.save.result.image.recovered", undefined, 2],
    ["run.save.turn.image", "EBUSY", 1],
    ["run.save.turn.image.recovered", undefined, 2],
    ["run.save.terminal", "ETIMEDOUT", 1],
    ["run.save.terminal.recovered", undefined, 2],
  ]);
  expect(JSON.stringify(diagnostics)).not.toMatch(
    /private|studio|Kioq|history-/,
  );
  await service.close();
  const reopened = await owner.reopen();
  const saved = await reopened.conversations.get(firstId);
  expect(saved?.run?.status).toBe("completed");
  expect(
    saved?.messages.filter((m) => m.role === "tool").map((m) => m.images),
  ).toEqual([[image]]);
  expect(
    saved?.messages.filter((m) => m.content === "saved answer"),
  ).toHaveLength(1);
  expect(saved?.messages.slice(0, messages.length)).toEqual(messages);
}, 20_000);

it("reconciles a stopped run after storage recovers without disturbing another live run", async () => {
  let rejectFirstTerminal = true;
  const { conversations } = await conversationOwner({
    faults: {
      runPrepare: async (input, perform) => {
        const value = input as PrepareRunCommit;
        if (
          rejectFirstTerminal &&
          value.sessionId === firstId &&
          ["completed", "failed"].includes(value.next.run?.status ?? "")
        )
          throw new Error("disk unavailable");
        return perform();
      },
    },
  });
  let releaseSecond!: () => void;
  const secondGate = new Promise<void>((resolve) => (releaseSecond = resolve));
  const events: RunEvent[] = [];
  const adapter = (sessionId: SessionId): ModelAdapter => ({
    async *stream() {
      if (sessionId === secondId) {
        yield { type: "text-delta", text: "still running" };
        await secondGate;
      } else {
        yield { type: "text-delta", text: "saved reply" };
      }
      yield { type: "completed" };
    },
  });
  const service = createRunComponent(
    conversations,
    modelProfiles(),
    new SessionEventJournal({ list: async () => [], append: async () => {} }),
    (event) => events.push(event),
    (_profile, input) => adapter(input.sessionId),
  );
  const input = (sessionId: SessionId, content: string) => ({
    sessionId,
    projectId: "project",
    content,
    selection: {
      profileId: "profile",
      model: "fixture",
      reasoningEffort: "none" as const,
    },
  });

  await service.start(input(firstId, "first"));
  await waitFor(() =>
    events.some(
      (event) =>
        event.sessionId === firstId &&
        event.type === "run.failed" &&
        event.message === RUN_SAVE_MESSAGES.failed,
    ),
  );
  expect((await conversations.get(firstId))?.run?.status).toBe("running");
  await expect(service.start(input(firstId, "blocked"))).rejects.toThrow(
    "终态仍无法保存",
  );

  await service.start(input(secondId, "other"));
  await waitFor(() =>
    events.some(
      (event) =>
        event.sessionId === secondId && event.type === "model.text.delta",
    ),
  );
  rejectFirstTerminal = false;
  await expect(
    service.start(input(firstId, "continue")),
  ).resolves.toHaveProperty("runId");
  await waitFor(
    () =>
      events.filter(
        (event) =>
          event.sessionId === firstId && event.type === "run.completed",
      ).length === 1,
  );
  expect(
    (await service.list()).find((run) => run.sessionId === secondId),
  ).toMatchObject({ status: "running", content: "still running" });
  const first = await conversations.get(firstId);
  expect(
    first?.messages
      .filter((message) => message.role === "user")
      .map((message) => message.content),
  ).toEqual(["first", "continue"]);

  releaseSecond();
  await waitFor(() =>
    events.some(
      (event) => event.sessionId === secondId && event.type === "run.completed",
    ),
  );
});

it("does not duplicate or downgrade a completed answer when its durable acknowledgement response is lost", async () => {
  let failAfterCommit = true;
  let acknowledgements = 0;
  const events: RunEvent[] = [];
  const { conversations } = await conversationOwner({
    faults: {
      runAcknowledge: async (_input, perform) => {
        acknowledgements++;
        const value = await perform();
        if (failAfterCommit) {
          failAfterCommit = false;
          throw new Error("acknowledgement response lost after commit");
        }
        return value;
      },
    },
  });
  const service = createRunComponent(
    conversations,
    modelProfiles(),
    new SessionEventJournal({ list: async () => [], append: async () => {} }),
    (event) => events.push(event),
    () => ({
      async *stream() {
        yield { type: "text-delta", text: "answer" };
        yield { type: "completed" };
      },
    }),
  );
  const input = {
    sessionId: firstId,
    projectId: "project",
    content: "question",
    selection: {
      profileId: "profile",
      model: "fixture",
      reasoningEffort: "none" as const,
    },
  };

  await service.start(input);
  await waitFor(() => events.some((event) => event.type === "run.completed"));
  expect(acknowledgements).toBe(2);
  expect(events.filter((event) => event.type === "run.failed")).toEqual([]);
  expect((await conversations.get(firstId))?.run?.status).toBe("completed");
  expect(
    (await conversations.get(firstId))?.messages.filter(
      (message) => message.role === "assistant" && message.content === "answer",
    ),
  ).toHaveLength(1);
  await service.start({ ...input, content: "continue" });
  await waitFor(
    () => events.filter((event) => event.type === "run.completed").length === 2,
  );
  const messages = (await conversations.get(firstId))?.messages ?? [];
  expect(
    messages.filter(
      (message) => message.role === "assistant" && message.content === "answer",
    ),
  ).toHaveLength(2);
  expect(messages.filter((message) => message.outcome === "failed")).toEqual(
    [],
  );
});

it("retries a pre-write terminal failure with the original message identity", async () => {
  let rejectTerminal = true;
  let modelCalls = 0;
  let releaseSecond!: () => void;
  const secondGate = new Promise<void>((resolve) => (releaseSecond = resolve));
  const { conversations } = await conversationOwner({
    faults: {
      runPrepare: async (input, perform) => {
        if (
          rejectTerminal &&
          (input as PrepareRunCommit).next.run?.status === "completed"
        )
          throw new Error("terminal write unavailable");
        return perform();
      },
    },
  });
  const events: RunEvent[] = [];
  const service = createRunComponent(
    conversations,
    modelProfiles(),
    new SessionEventJournal({ list: async () => [], append: async () => {} }),
    (event) => events.push(event),
    () => ({
      async *stream() {
        modelCalls++;
        if (modelCalls === 1) {
          yield { type: "text-delta", text: "original answer" };
          yield { type: "completed" };
          return;
        }
        await secondGate;
        yield { type: "completed" };
      },
    }),
  );
  const input = {
    sessionId: firstId,
    projectId: "project",
    content: "question",
    selection: {
      profileId: "profile",
      model: "fixture",
      reasoningEffort: "none" as const,
    },
  };

  await service.start(input);
  await waitFor(() => events.some((event) => event.type === "run.failed"));
  await expect(service.start({ ...input, content: "blocked" })).rejects.toThrow(
    "终态仍无法保存",
  );
  rejectTerminal = false;
  await service.start({ ...input, content: "continue" });
  expect(
    (await conversations.get(firstId))?.messages.filter(
      (message) =>
        message.role === "assistant" && message.content === "original answer",
    ),
  ).toHaveLength(1);
  releaseSecond();
  await waitFor(() => modelCalls === 2);
});

it("does not revive a deleted conversation while reconciling its terminal", async () => {
  let rejectTerminal = true;
  const owner = await conversationOwner({
    faults: {
      runPrepare: async (input, perform) => {
        if (
          rejectTerminal &&
          (input as PrepareRunCommit).next.run?.status === "completed"
        )
          throw new Error("terminal write unavailable");
        return perform();
      },
    },
  });
  const conversations = owner.conversations;
  const events: RunEvent[] = [];
  const service = createRunComponent(
    conversations,
    modelProfiles(),
    new SessionEventJournal({ list: async () => [], append: async () => {} }),
    (event) => events.push(event),
    () => ({
      async *stream() {
        yield { type: "completed" };
      },
    }),
  );
  const input = {
    sessionId: firstId,
    projectId: "project",
    content: "question",
    selection: {
      profileId: "profile",
      model: "fixture",
      reasoningEffort: "none" as const,
    },
  };
  await service.start(input);
  await waitFor(() => events.some((event) => event.type === "run.failed"));
  rejectTerminal = false;
  await conversations.delete(firstId);

  await expect(
    service.start({ ...input, content: "continue" }),
  ).rejects.toThrow("对话已删除");
  expect(
    (await owner.records.get({ id: firstId, includeDeleted: true }))?.deletedAt,
  ).toBeDefined();
});

it("keeps a persisted terminal state when its journal and emit both fail", async () => {
  const { conversations } = await conversationOwner();
  const eventStore: SessionEventStore = {
    list: async () => [],
    append: async (event: SessionEvent) => {
      if (event.type === "run.completed")
        throw new Error("journal unavailable");
    },
  };
  const events: RunEvent[] = [];
  const service = createRunComponent(
    conversations,
    modelProfiles(),
    new SessionEventJournal(eventStore),
    (event) => {
      if (event.type === "run.completed") throw new Error("window closed");
      events.push(event);
    },
    () => ({
      async *stream() {
        yield { type: "text-delta", text: "answer" };
        yield { type: "completed" };
      },
    }),
  );

  await service.start({
    sessionId: firstId,
    projectId: "project",
    content: "question",
    selection: {
      profileId: "profile",
      model: "fixture",
      reasoningEffort: "none",
    },
  });
  await waitFor(
    async () => (await conversations.get(firstId))?.run?.status === "completed",
  );
  const saved = await conversations.get(firstId);
  expect(saved?.run?.status).toBe("completed");
  expect(events.filter((event) => event.type === "run.failed")).toEqual([]);
  expect((await service.list())[0]?.status).toBe("completed");
  expect(
    saved?.messages.filter(
      (message: ChatMessage) =>
        message.role === "assistant" && message.content === "answer",
    ),
  ).toHaveLength(1);
  await expect(service.close()).rejects.toThrow(
    "Run shutdown could not complete its durable cleanup",
  );
});

it.each(["refused", "receipt-lost"] as const)(
  "continues the same session after its completed journal batch was %s",
  async (fault) => {
    const { conversations, runs } = await conversationOwner();
    let blocked = true;
    let rejected = 0;
    let modelCalls = 0;
    const events: RunEvent[] = [];
    const journal = new SessionEventJournal({
      ...runs.journal,
      async appendBatch(batch) {
        if (!blocked || !batch.some((event) => event.type === "run.completed"))
          return runs.journal.appendBatch(batch);
        if (fault === "receipt-lost") await runs.journal.appendBatch(batch);
        rejected++;
        throw Object.assign(new Error("disk unavailable"), { code: "ENOSPC" });
      },
    });
    const service = createRunComponent(
      conversations,
      modelProfiles(),
      journal,
      (event) => events.push(event),
      () => ({
        async *stream() {
          modelCalls++;
          yield { type: "text-delta", text: `answer ${modelCalls}` };
          yield { type: "completed" };
        },
      }),
    );
    const input = {
      sessionId: firstId,
      projectId: "project",
      content: "first question",
      selection: {
        profileId: "profile",
        model: "fixture",
        reasoningEffort: "none" as const,
      },
    };
    const first = await service.start(input);
    await waitFor(() => events.some((event) => event.type === "run.completed"));
    expect(rejected).toBe(1);
    expect((await conversations.get(firstId))?.run?.status).toBe("completed");
    const initialHistory = await journal.read(firstId);
    expect(
      initialHistory.filter((event) => event.type === "run.completed"),
    ).toHaveLength(fault === "receipt-lost" ? 1 : 0);

    blocked = false;
    const second = await service.start({
      ...input,
      content: "second question",
    });
    await waitFor(() =>
      events.some(
        (event) =>
          event.runId === second.runId && event.type === "run.completed",
      ),
    );
    await service.close();
    const history = await journal.read(firstId);
    expect(history.slice(0, initialHistory.length)).toEqual(initialHistory);
    expect(
      history
        .filter((event) =>
          ["run.started", "run.completed"].includes(event.type),
        )
        .map(({ type, runId }) => [type, runId]),
    ).toEqual([
      ["run.started", first.runId],
      ["run.completed", first.runId],
      ["run.started", second.runId],
      ["run.completed", second.runId],
    ]);
    expect(
      events.filter((event) => event.type === "run.completed"),
    ).toHaveLength(2);
    expect(events.filter((event) => event.type === "run.failed")).toEqual([]);
    expect(
      (await conversations.get(firstId))?.messages.map(
        (message) => message.content,
      ),
    ).toEqual(["first question", "answer 1", "second question", "answer 2"]);
    expect(modelCalls).toBe(2);
  },
);

it("reconciles a partially persisted beginRun without executing the model", async () => {
  let failAfterStartingWrite = true;
  let modelCalls = 0;
  const { conversations } = await conversationOwner({
    faults: {
      runCommit: async (input, perform) => {
        const value = await perform();
        if (
          failAfterStartingWrite &&
          (input as RunSessionCommit).data.run?.status === "starting"
        ) {
          failAfterStartingWrite = false;
          throw new Error("index unavailable");
        }
        return value;
      },
    },
  });
  const service = createRunComponent(
    conversations,
    modelProfiles(),
    new SessionEventJournal({ list: async () => [], append: async () => {} }),
    () => {},
    () => ({
      async *stream() {
        modelCalls++;
        yield { type: "completed" };
      },
    }),
  );
  const input = {
    sessionId: firstId,
    projectId: "project",
    content: "first",
    selection: {
      profileId: "profile",
      model: "fixture",
      reasoningEffort: "none" as const,
    },
  };

  await expect(service.start(input)).rejects.toThrow("index unavailable");
  expect(modelCalls).toBe(0);
  expect((await conversations.get(firstId))?.run).toMatchObject({
    status: "failed",
    error: "任务启动状态未完整保存；模型尚未执行。",
  });
  await expect(
    service.start({ ...input, content: "continue" }),
  ).resolves.toHaveProperty("runId");
  await waitFor(() => modelCalls === 1);
  expect(
    (await conversations.get(firstId))?.messages
      .filter((message) => message.role === "user")
      .map((message) => message.content),
  ).toEqual(["first", "continue"]);
});

it("retains an unstarted run identity when its immediate verification read fails", async () => {
  let failStartingWrite = true;
  let failVerificationRead = false;
  let storageUnavailable = false;
  let modelCalls = 0;
  const { conversations } = await conversationOwner({
    faults: {
      recordGet: async (_input, perform) => {
        if (failVerificationRead) {
          failVerificationRead = false;
          storageUnavailable = true;
          throw new Error("read temporarily unavailable");
        }
        if (storageUnavailable) throw new Error("storage unavailable");
        return perform();
      },
      runCommit: async (input, perform) => {
        const value = await perform();
        if (
          failStartingWrite &&
          (input as RunSessionCommit).data.run?.status === "starting"
        ) {
          failStartingWrite = false;
          failVerificationRead = true;
          throw new Error("index unavailable");
        }
        return value;
      },
    },
  });
  const service = createRunComponent(
    conversations,
    modelProfiles(),
    new SessionEventJournal({ list: async () => [], append: async () => {} }),
    () => {},
    () => ({
      async *stream() {
        modelCalls++;
        yield { type: "completed" };
      },
    }),
  );
  const input = {
    sessionId: firstId,
    projectId: "project",
    content: "question",
    selection: {
      profileId: "profile",
      model: "fixture",
      reasoningEffort: "none" as const,
    },
  };

  await expect(service.start(input)).rejects.toThrow("index unavailable");
  expect(modelCalls).toBe(0);
  await expect(service.start({ ...input, content: "blocked" })).rejects.toThrow(
    "启动状态仍无法确认",
  );
  storageUnavailable = false;
  await expect(
    service.start({ ...input, content: "continue" }),
  ).resolves.toHaveProperty("runId");
  await waitFor(() => modelCalls === 1);
  expect(
    (await conversations.get(firstId))?.messages
      .filter((message) => message.role === "user")
      .map((message) => message.content),
  ).toEqual(["question", "continue"]);
});

it("does not acknowledge a lost send with the next identical queued message", async () => {
  const fixture = await conversationOwner();
  const events: RunEvent[] = [];
  let calls = 0;
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const service = createRunComponent(
    fixture.conversations,
    modelProfiles(),
    new SessionEventJournal(fixture.runs.journal),
    (event) => events.push(event),
    () => ({
      async *stream() {
        const turn = ++calls;
        if (turn === 1) await blocked;
        yield { type: "text-delta", text: "answer " + turn };
        yield { type: "completed" };
      },
    }),
  );
  const send = {
    sessionId: firstId, projectId: "project", content: "same message",
    selection: { profileId: "profile", model: "fixture", reasoningEffort: "none" as const },
  };
  const submissionId = "082e07df-4174-4a51-80fc-60870857774d";
  const messageId = "07652ed2-4cfe-48ff-ad10-1914c05fe1ff";
  try {
    const initial = await service.start({ ...send, submissionId });
    await waitFor(() => calls === 1);
    expect((await fixture.conversations.get(firstId))?.run).toMatchObject({
      runId: initial.runId, submissionId, status: "running",
    });
    await service.enqueue({ ...send, runId: initial.runId, messageId });
    release();
    await waitFor(() => events.filter(e => e.type === "run.completed").length === 2);
    const next = (await fixture.conversations.get(firstId))!;
    expect(next.run).toMatchObject({ status: "completed", startMessageId: messageId });
    expect(next.run?.runId).not.toBe(initial.runId);
    expect(next.run?.submissionId).toBeUndefined();
    expect((await service.list()).find(r => r.runId === next.run?.runId)?.submissionId).toBeUndefined();
    expect(calls).toBe(2);
    expect(next.messages.map(m => m.content)).toEqual([send.content, "answer 1", send.content, "answer 2"]);
  } finally {
    release();
    await service.close();
  }
  const reopened = await fixture.reopen();
  const restored = (await reopened.conversations.get(firstId))!;
  expect(restored.run?.submissionId).toBeUndefined();
  expect(restored.run?.startMessageId).toBe(messageId);
  expect(restored.messages.filter(m => m.id === messageId)).toHaveLength(1);
});

it("reopens the exact submitted turn after a lost receipt and a newer run without a second model invocation", async () => {
  const fixture = await conversationOwner();
  const events: RunEvent[] = [];
  const calls: string[] = [];
  const service = createRunComponent(
    fixture.conversations,
    modelProfiles(),
    new SessionEventJournal(fixture.runs.journal),
    event => events.push(event),
    () => ({
      async *stream() {
        calls.push("model");
        yield { type: "text-delta", text: "answer" };
        yield { type: "completed" };
      },
    }),
  );
  const send = {
    sessionId: firstId, projectId: "project", content: "same message",
    selection: { profileId: "profile", model: "fixture", reasoningEffort: "none" as const },
    submissionId: "082e07df-4174-4a51-80fc-60870857774d",
  };
  const report = vi.fn();
  const open = () => new RunSubmissions(fixture.root, report);
  let receipts = open();
  try {
    const first = await receipts.start("chat", send, service);
    await waitFor(() => events.filter(e => e.type === "run.completed").length === 1);
    const next = await receipts.start("chat", { ...send, submissionId: "07652ed2-4cfe-48ff-ad10-1914c05fe1ff" }, service);
    expect(next.runId).not.toEqual(first.runId);
    await waitFor(() => events.filter(e => e.type === "run.completed").length === 2);
    receipts.close();
    receipts = open();
    expect(await receipts.start("chat", send, service)).toEqual(first);
    await expect(receipts.start("chat", { ...send, sessionId: secondId }, service)).rejects.toThrow("different request");
    expect(calls).toEqual(["model", "model"]);
    expect((await fixture.conversations.get(firstId))!.messages.map(m => m.content))
      .toEqual(["same message", "answer", "same message", "answer"]);
    expect(report).not.toHaveBeenCalled();
  } finally {
    receipts.close();
    await service.close();
  }
  const reopened = await fixture.reopen();
  expect((await reopened.conversations.get(firstId))?.messages).toHaveLength(4);
});

it("shares an in-progress start with its own operation and refuses a competing operation before model dispatch", async () => {
  const fixture = await conversationOwner();
  const waiting = Promise.withResolvers<void>();
  const seen = Promise.withResolvers<void>();
  const events: RunEvent[] = [];
  const profiles = modelProfiles() as unknown as { resolve(): Promise<unknown> };
  const original = profiles.resolve;
  profiles.resolve = async () => {
    seen.resolve();
    await waiting.promise;
    return original();
  };
  const turn = vi.fn();
  const service = createRunComponent(
    fixture.conversations, profiles as never,
    new SessionEventJournal(fixture.runs.journal), event => events.push(event),
    () => ({ async *stream() {
      turn();
      yield { type: "text-delta", text: "answer" };
      yield { type: "completed" };
    } }),
  );
  const request = {
    sessionId: firstId, projectId: "project", content: "question",
    selection: { profileId: "profile", model: "fixture", reasoningEffort: "none" as const },
    submissionId: "08bb1dea-ab42-4d84-97bd-f89c02c44003",
  };
  const receipts = new RunSubmissions(fixture.root, vi.fn());
  const first = receipts.start("chat", request, service);
  try {
    await Promise.race([seen.promise, first.then(() => { throw new Error("Expected preparation"); })]);
    const matching = receipts.start("chat", { ...request }, service);
    await expect(receipts.start("chat", {
      ...request, submissionId: "1ed69529-8cab-46b9-ab8e-4d40735afc16",
    }, service)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(turn).not.toHaveBeenCalled();
    waiting.resolve();
    expect(await matching).toEqual(await first);
    await waitFor(() => events.some(event => event.type === "run.completed"));
    expect(turn).toHaveBeenCalledOnce();
  } finally {
    waiting.resolve();
    await first.catch(() => {});
    receipts.close();
    await service.close();
  }
});

// Exercise the public workflow, durable admission and built agent together. Only
// the local CLI transport is substituted. Retrying must never reissue /compact.
const commandInput = {
  sessionId: firstId, projectId: "project", content: "/compact",
  submissionId: "5d8d3d24-0619-4b58-b7fb-457eb61f934c",
  selection: { profileId: "profile", model: "fixture", reasoningEffort: "none" as const },
};
function commandRun(
  owner: Awaited<ReturnType<typeof conversationOwner>>,
  stream: ModelAdapter["stream"],
) {
  const events: RunEvent[] = [];
  const diagnostics: DiagnosticEvent[] = [];
  const args: Parameters<typeof createRunComponent> = [
    owner.conversations, modelProfiles(), new SessionEventJournal(owner.runs.journal),
    event => events.push(event), () => ({ stream }),
  ];
  args[20] = event => diagnostics.push(event);
  const service = createRunComponent(...args);
  const receipts = new RunSubmissions(owner.root, error => { throw error; });
  return {
    events, diagnostics, service,
    request: () => receipts.start("composer", commandInput, service),
    async close() {
      try { await service.close(); } finally { receipts.close(); }
    },
  };
}

it.each(["write", "reply"])(
  "preserves a command handover and returns its single run after a lost running %s",
  async fault => {
    let attempts = 0;
    let committed = 0;
    const owner = await conversationOwner({
      faults: {
        runCommit: async (input, perform) => {
          const row = (input as RunSessionCommit).data.run;
          if (row?.status !== "running" || row.submissionId !== commandInput.submissionId ||
              run.events.some(e => e.type === "run.started")) return perform();
          attempts++;
          if (attempts === 1 && fault === "write")
            throw Object.assign(new Error("fixture activation busy"), { code: "EBUSY" });
          const value = await perform();
          committed++;
          if (attempts === 1)
            throw Object.assign(new Error("fixture activation timeout"), { code: "ETIMEDOUT" });
          return value;
        },
      },
    });
    const received: string[] = [];
    const run = commandRun(owner, async function* (input) {
      received.push(input.messages.at(-1)!.content);
      yield { type: "text-delta", text: "compact finished" };
      yield { type: "completed" };
    });
    let runId;
    try {
      const first = await run.request();
      runId = first.runId;
      await vi.waitFor(() => expect(run.events.some(e => ["run.completed", "run.failed"].includes(e.type))).toBe(true));
      expect(run.events.filter(e => e.type === "run.failed")).toEqual([]);
      expect(run.events.filter(e => e.type === "run.started")).toHaveLength(1);
      expect(run.diagnostics.filter(e => e.operation === "run.save.activation.recovered"))
        .toMatchObject([{ attempt: 2 }]);
      expect(received).toEqual(["/compact"]);
      expect((await run.request()).runId).toBe(runId);
      expect(committed).toBe(1);
    } finally { await run.close(); }
    const reopened = await owner.reopen();
    const later = commandRun(reopened, async function* () { throw new Error("unexpected redispatch"); });
    try {
      expect((await later.request()).runId).toBe(runId);
      expect((await reopened.stored(firstId))?.run).toMatchObject({ runId, status: "completed" });
      expect((await reopened.stored(firstId))?.messages.map(m => m.content)).toEqual(["/compact", "compact finished"]);
      expect(later.events).toEqual([]);
    } finally { await later.close(); }
  },
);

it("keeps the command dispatch while failed result and lifecycle settlement are both unavailable", async () => {
  let refuse = true;
  const attempts: string[] = [];
  const owner = await conversationOwner({
    faults: {
      runPrepare: async (input, perform) => {
        const value = input as PrepareRunCommit;
        if (value.next.run?.status === "failed") {
          attempts.push(value.recordCommit.appendMessages?.[0]?.id ?? "absent");
          if (refuse) throw Object.assign(new Error("fixture settlement unavailable"), { code: "ENOSPC" });
        }
        return perform();
      },
    },
  });
  let calls = 0;
  const run = commandRun(owner, async function* () {
    calls++;
    yield { type: "text-delta", text: "compact refused" };
    throw new Error("Command failed");
  });
  let runId;
  try {
    runId = (await run.request()).runId;
    await vi.waitFor(() => expect(run.events.some(e => e.type === "run.failed")).toBe(true));
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).not.toBe("absent");
    const before = await owner.stored(firstId);
    expect(before?.run).toMatchObject({ status: "running", runId, submissionId: commandInput.submissionId });
    expect(before?.messages.map(m => m.content)).toEqual(["/compact"]);
    expect((await run.request()).runId).toBe(runId);
    expect(calls).toBe(1);
    refuse = false;
  } finally {
    refuse = false;
    await run.close();
  }
  const reopened = await owner.reopen();
  const saved = await reopened.stored(firstId);
  expect(saved?.run).toMatchObject({ status: "failed", runId, error: "Command failed" });
  expect(saved?.messages.filter(m => m.outcome === "failed")).toMatchObject([
    { id: attempts[0], content: "compact refused", sourceRunId: runId },
  ]);
  expect(attempts.length).toBeGreaterThan(1);
  expect(new Set(attempts)).toEqual(new Set([attempts[0]]));
  expect(calls).toBe(1);
});

it.each(["cancel", "permanent"])("does not launch a command after activation cannot proceed on %s", async fault => {
  const blocked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let writes = 0;
  const owner = await conversationOwner({
    faults: {
      runCommit: async (input, perform) => {
        const current = (input as RunSessionCommit).data.run;
        if (current?.status !== "running") return perform();
        writes++;
        blocked.resolve();
        await release.promise;
        throw Object.assign(new Error("private command storage detail"), {
          code: fault === "cancel" ? "EBUSY" : "ENOSPC",
        });
      },
    },
  });
  let calls = 0;
  const run = commandRun(owner, async function* () {
    calls++;
    yield { type: "completed" };
  });
  try {
    const { runId } = await run.request();
    await blocked.promise;
    if (fault === "cancel") expect(run.service.cancel(runId)).toBe(true);
    release.resolve();
    const status = fault === "cancel" ? "cancelled" : "failed";
    await vi.waitFor(async () => expect((await owner.stored(firstId))?.run?.status).toBe(status));
    expect((await run.request()).runId).toBe(runId);
    expect(writes).toBe(1);
    expect(calls).toBe(0);
    expect(run.events.filter(e => e.type === "run.started")).toEqual([]);
    expect(JSON.stringify([run.events, run.diagnostics])).not.toContain("private command storage detail");
    if (fault === "permanent")
      expect((await owner.stored(firstId))?.run?.error).toBe(RUN_SAVE_MESSAGES.full);
  } finally { release.resolve(); await run.close(); }
});
