import { expect, it } from "vitest";
import type {
  Conversation,
  ConversationSummary,
  RunId,
  SessionId,
} from "@modera/contracts";
import { ConversationService } from "../apps/desktop/src/main/services/conversation-service";
import type { ConversationRepository } from "../apps/desktop/src/main/services/conversation-service";

class MemoryRepository implements ConversationRepository {
  readonly values = new Map<SessionId, Conversation>();
  summaries?: readonly ConversationSummary[];
  writes = 0;

  async list(): Promise<readonly ConversationSummary[]> {
    return this.summaries ?? [...this.values.values()];
  }

  async get(id: SessionId): Promise<Conversation | null> {
    return this.values.get(id) ?? null;
  }

  async save(conversation: Conversation): Promise<void> {
    this.writes += 1;
    this.values.set(conversation.id, structuredClone(conversation));
  }
}

const id = "00000000-0000-0000-0000-000000000101" as SessionId;
const runId = "00000000-0000-0000-0000-000000000201" as RunId;
const now = "2026-09-12T00:00:00.000Z";

function lifecycle(status: "starting" | "running" | "paused" = "starting") {
  return {
    version: 1 as const,
    runId,
    status,
    phase: "model" as const,
    startedAt: now,
    updatedAt: now,
  };
}

it("commits observation intent with the final message and retains it until durable acknowledgement", async () => {
  const repository = new MemoryRepository();
  const service = new ConversationService(repository);
  await service.beginRun(
    id,
    "project",
    { id: "user", role: "user", content: "task", createdAt: now },
    lifecycle(),
  );
  const intent = {
    runId,
    startMessageId: "user",
    endMessageId: "answer",
    selection: {
      profileId: "profile",
      model: "test",
      reasoningEffort: "none" as const,
    },
  };
  const message = {
    id: "answer",
    role: "assistant" as const,
    content: "done",
    createdAt: now,
  };
  const save = repository.save.bind(repository);
  let fail = true;
  repository.save = async (value) => {
    if (fail) throw new Error("disk unavailable");
    await save(value);
  };
  await expect(
    service.finishRun(
      id,
      "project",
      runId,
      "completed",
      message,
      undefined,
      intent,
    ),
  ).rejects.toThrow("disk unavailable");
  expect((await service.get(id))?.messages).toHaveLength(1);
  expect(await service.pendingObservationIntents()).toEqual([]);
  fail = false;
  await service.finishRun(
    id,
    "project",
    runId,
    "completed",
    message,
    undefined,
    intent,
  );
  const restarted = new ConversationService(repository);
  expect(await restarted.pendingObservationIntents()).toEqual([
    { ...intent, sessionId: id, projectId: "project" },
  ]);
  fail = true;
  await expect(
    restarted.acknowledgeObservation(id, "project", runId),
  ).rejects.toThrow("disk unavailable");
  expect(await restarted.pendingObservationIntents()).toHaveLength(1);
  fail = false;
  await restarted.acknowledgeObservation(id, "project", runId);
  expect(await restarted.pendingObservationIntents()).toEqual([]);
  expect((await restarted.get(id))?.messages).toHaveLength(2);
});

it("atomically stores the first user message with the starting lifecycle", async () => {
  const repository = new MemoryRepository();
  const service = new ConversationService(repository);
  await service.beginRun(
    id,
    "project",
    { id: "user", role: "user", content: "执行任务", createdAt: now },
    lifecycle(),
  );

  expect(repository.writes).toBe(1);
  expect(await service.listRuns()).toMatchObject([
    { sessionId: id, projectId: "project", runId, status: "starting" },
  ]);
  expect(
    (await service.get(id))?.messages.map((message) => message.id),
  ).toEqual(["user"]);
  await expect(
    service.beginRun(
      id,
      "project",
      { id: "second", role: "user", content: "重复", createdAt: now },
      {
        ...lifecycle(),
        runId: "00000000-0000-0000-0000-000000000202" as RunId,
      },
    ),
  ).rejects.toThrow("已有任务");
});

it("reconciles leftover active states without consuming uncertain tool checkpoints", async () => {
  const repository = new MemoryRepository();
  repository.values.set(id, {
    id,
    projectId: "project",
    title: "恢复",
    createdAt: now,
    updatedAt: now,
    messages: [{ id: "user", role: "user", content: "写文件", createdAt: now }],
    run: { ...lifecycle("paused"), phase: "tool" },
    toolExecution: {
      version: 1,
      runId,
      assistant: {
        id: "assistant",
        role: "assistant",
        content: "",
        createdAt: now,
        toolCalls: [{ id: "call", name: "write", input: {} }],
      },
      dispatched: ["call"],
      results: [],
    },
  });

  const service = new ConversationService(repository);
  await service.interruptActiveRuns();
  const recovered = await service.get(id);
  expect(recovered?.run?.status).toBe("interrupted");
  expect(recovered?.toolExecution?.dispatched).toEqual(["call"]);
  expect(recovered?.messages).toHaveLength(1);
});

it("repairs a stale active index projection from terminal conversation data", async () => {
  const repository = new MemoryRepository();
  const completed: Conversation = {
    id,
    projectId: "project",
    title: "已完成",
    createdAt: now,
    updatedAt: now,
    messages: [],
    run: { ...lifecycle("running"), status: "completed" },
  };
  repository.values.set(id, completed);
  repository.summaries = [{ ...completed, run: lifecycle("running") }];

  await new ConversationService(repository).interruptActiveRuns();

  expect(repository.writes).toBe(1);
  expect((await repository.get(id))?.run?.status).toBe("completed");
});

it("commits terminal state, uncertain tool results and partial output in one write", async () => {
  const repository = new MemoryRepository();
  repository.values.set(id, {
    id,
    projectId: "project",
    title: "失败",
    createdAt: now,
    updatedAt: now,
    messages: [{ id: "user", role: "user", content: "写文件", createdAt: now }],
    run: { ...lifecycle("running"), phase: "tool" },
    toolExecution: {
      version: 1,
      runId,
      assistant: {
        id: "assistant",
        role: "assistant",
        content: "",
        createdAt: now,
        toolCalls: [{ id: "call", name: "write", input: {} }],
      },
      dispatched: ["call"],
      results: [],
    },
  });
  const service = new ConversationService(repository);
  await service.finishRun(
    id,
    "project",
    runId,
    "failed",
    {
      id: "partial",
      role: "assistant",
      content: "部分输出",
      createdAt: now,
      outcome: "failed",
    },
    "provider stopped",
  );

  expect(repository.writes).toBe(1);
  const result = await service.get(id);
  expect(result?.run).toMatchObject({
    status: "failed",
    error: "provider stopped",
  });
  expect(result?.toolExecution).toBeUndefined();
  expect(JSON.parse(result!.messages[2]!.content).error.code).toBe(
    "EXECUTION_UNKNOWN",
  );
  expect(result?.messages.at(-1)).toMatchObject({
    id: "partial",
    outcome: "failed",
  });
});

it("discovers an unindexed first conversation and archives its interrupted draft exactly once", async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { JsonConversationRepository } =
    await import("../apps/desktop/src/main/infrastructure/json-conversation-repository");
  const root = await mkdtemp(join(tmpdir(), "modera-recovery-"));
  try {
    await mkdir(join(root, "conversations"));
    await writeFile(
      join(root, "conversations", `${id}.json`),
      JSON.stringify({
        id,
        projectId: "project",
        title: "first",
        createdAt: now,
        updatedAt: now,
        messages: [{ id: "u", role: "user", content: "task", createdAt: now }],
        run: {
          ...lifecycle("running"),
          content: "partial response",
          thinking: "partial thought",
        },
      }),
    );
    const service = new ConversationService(
      new JsonConversationRepository(root),
    );
    await service.interruptActiveRuns();
    await service.interruptActiveRuns();
    expect(await service.list("project")).toHaveLength(1);
    expect((await service.get(id))?.run?.status).toBe("interrupted");
    expect((await service.get(id))?.messages.at(-1)).toMatchObject({
      content: "partial response",
      outcome: "failed",
    });
    await service.beginRun(
      id,
      "project",
      { id: "next", role: "user", content: "continue", createdAt: now },
      { ...lifecycle(), runId: "new" as RunId },
    );
    expect(
      (await service.get(id))?.messages.map((message) => message.content),
    ).toEqual(["task", "partial response", "continue"]);
  } finally {
    // mkdtemp creates this task-owned directory directly under the system temp root.
    if (!root.startsWith(join(tmpdir(), "modera-recovery-")))
      throw new Error("Unexpected temporary directory");
    await rm(root, { recursive: true, force: true });
  }
});

it("writes streaming drafts without rewriting history or index, and invalidates old drafts at committed boundaries", async () => {
  const { mkdtemp, readFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { JsonConversationRepository } =
    await import("../apps/desktop/src/main/infrastructure/json-conversation-repository");
  const root = await mkdtemp(join(tmpdir(), "modera-draft-"));
  try {
    const service = new ConversationService(
      new JsonConversationRepository(root),
    );
    await service.beginRun(
      id,
      "project",
      {
        id: "u",
        role: "user",
        content: "history".repeat(100000),
        createdAt: now,
      },
      lifecycle("running"),
    );
    const history = await readFile(
      join(root, "conversations", `${id}.json`),
      "utf8",
    );
    const index = await readFile(join(root, "index.json"), "utf8");
    for (let i = 0; i < 10; i++)
      await service.updateRunDraft(id, runId, {
        content: `stream ${i}`,
        thinking: "draft thinking",
      });
    expect(
      await readFile(join(root, "conversations", `${id}.json`), "utf8"),
    ).toBe(history);
    expect(await readFile(join(root, "index.json"), "utf8")).toBe(index);
    expect((await service.get(id))?.run?.content).toBe("stream 9");
    await service.appendToolTurn(id, [
      { id: "a", role: "assistant", content: "stream 9", createdAt: now },
    ]);
    expect((await service.get(id))?.run?.content).toBe("");
    await service.updateRunDraft(id, runId, { content: "next draft" });
    const restarted = new ConversationService(
      new JsonConversationRepository(root),
    );
    await restarted.interruptActiveRuns();
    expect((await restarted.get(id))?.messages.at(-1)?.content).toBe(
      "next draft",
    );
    const rebuiltIndex = await readFile(join(root, "index.json"), "utf8");
    expect(rebuiltIndex).not.toContain("next draft");
    expect(rebuiltIndex.length).toBeLessThan(1500);
  } finally {
    if (!root.startsWith(join(tmpdir(), "modera-draft-")))
      throw new Error("Unexpected temporary directory");
    await rm(root, { recursive: true, force: true });
  }
});
