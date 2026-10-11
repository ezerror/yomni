import { expect, it } from "vitest";
import type {
  ChatMessage,
  Conversation,
  RunEvent,
  SessionEvent,
  SessionId,
} from "@modera/contracts";
import {
  SessionEventJournal,
  type SessionEventStore,
} from "@modera/agent-host";
import { type ModelAdapter } from "@modera/contracts";
import { ConversationService } from "../apps/desktop/src/main/services/conversation-service";
import { RunService } from "./fixtures/default-agent";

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
  const stored = new Map<SessionId, Conversation>();
  let rejectFirstTerminal = true;
  const conversations = new ConversationService({
    list: async () => [...stored.values()],
    get: async (id) => stored.get(id) ?? null,
    save: async (value) => {
      if (
        rejectFirstTerminal &&
        value.id === firstId &&
        ["completed", "failed"].includes(value.run?.status ?? "")
      )
        throw new Error("disk unavailable");
      stored.set(value.id, structuredClone(value));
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
      }
      yield { type: "completed" };
    },
  });
  const service = new RunService(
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

it("does not duplicate or downgrade a completed answer when only its index write fails", async () => {
  let stored: Conversation | null = null;
  let failAfterCommit = true;
  const events: RunEvent[] = [];
  const conversations = new ConversationService({
    list: async () => (stored ? [stored] : []),
    get: async () => stored,
    save: async (value) => {
      stored = structuredClone(value);
      if (failAfterCommit && value.run?.status === "completed") {
        failAfterCommit = false;
        throw new Error("index write failed after conversation commit");
      }
    },
  });
  const service = new RunService(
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
  await waitFor(() =>
    events.some(
      (event) =>
        event.type === "run.failed" && event.message.includes("状态保存失败"),
    ),
  );
  expect((await conversations.get(firstId))?.run?.status).toBe("completed");
  expect(
    (await conversations.get(firstId))?.messages.filter(
      (message) => message.role === "assistant" && message.content === "answer",
    ),
  ).toHaveLength(1);
  await service.start({ ...input, content: "continue" });
  await waitFor(() => events.some((event) => event.type === "run.completed"));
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
  let stored: Conversation | null = null;
  let rejectTerminal = true;
  let modelCalls = 0;
  let releaseSecond!: () => void;
  const secondGate = new Promise<void>((resolve) => (releaseSecond = resolve));
  const conversations = new ConversationService({
    list: async () => (stored ? [stored] : []),
    get: async () => stored,
    save: async (value) => {
      if (rejectTerminal && value.run?.status === "completed")
        throw new Error("terminal write unavailable");
      stored = structuredClone(value);
    },
  });
  const events: RunEvent[] = [];
  const service = new RunService(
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
  let stored: Conversation | null = null;
  let rejectTerminal = true;
  const conversations = new ConversationService({
    list: async () => (stored ? [stored] : []),
    get: async () => stored,
    save: async (value) => {
      if (rejectTerminal && value.run?.status === "completed")
        throw new Error("terminal write unavailable");
      stored = structuredClone(value);
    },
  });
  const events: RunEvent[] = [];
  const service = new RunService(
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
  expect((stored as Conversation | null)?.deletedAt).toBeDefined();
});

it("keeps a persisted terminal state when its journal and emit both fail", async () => {
  let stored: Conversation | null = null;
  const conversations = new ConversationService({
    list: async () => (stored ? [stored] : []),
    get: async () => stored,
    save: async (value) => {
      stored = structuredClone(value);
    },
  });
  const eventStore: SessionEventStore = {
    list: async () => [],
    append: async (event: SessionEvent) => {
      if (event.type === "run.completed")
        throw new Error("journal unavailable");
    },
  };
  const events: RunEvent[] = [];
  const service = new RunService(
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
});

it("reconciles a partially persisted beginRun without executing the model", async () => {
  let stored: Conversation | null = null;
  let failAfterStartingWrite = true;
  let modelCalls = 0;
  const conversations = new ConversationService({
    list: async () => (stored ? [stored] : []),
    get: async () => stored,
    save: async (value) => {
      stored = structuredClone(value);
      if (failAfterStartingWrite && value.run?.status === "starting") {
        failAfterStartingWrite = false;
        throw new Error("index unavailable");
      }
    },
  });
  const service = new RunService(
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
  let stored: Conversation | null = null;
  let failStartingWrite = true;
  let failVerificationRead = false;
  let storageUnavailable = false;
  let modelCalls = 0;
  const conversations = new ConversationService({
    list: async () => (stored ? [stored] : []),
    get: async () => {
      if (failVerificationRead) {
        failVerificationRead = false;
        storageUnavailable = true;
        throw new Error("read temporarily unavailable");
      }
      if (storageUnavailable) throw new Error("storage unavailable");
      return stored;
    },
    save: async (value) => {
      stored = structuredClone(value);
      if (failStartingWrite && value.run?.status === "starting") {
        failStartingWrite = false;
        failVerificationRead = true;
        throw new Error("index unavailable");
      }
    },
  });
  const service = new RunService(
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
