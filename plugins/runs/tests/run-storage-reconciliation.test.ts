import { expect, it } from "vitest";
import type {
  ChatMessage,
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
import { createRunComponent } from "./fixtures/run-component";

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
        event.message.includes("状态保存失败"),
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
