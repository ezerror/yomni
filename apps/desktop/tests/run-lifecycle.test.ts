import { expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Conversation, RunId, SessionId } from "@yomni/contracts";
import { conversationOwner } from "./fixtures/conversation-owner";

const id = "00000000-0000-0000-0000-000000000101" as SessionId;
const runId = "00000000-0000-0000-0000-000000000201" as RunId;
const now = "2026-09-12T00:00:00.000Z";
const user = {
  id: "user",
  role: "user" as const,
  content: "task",
  createdAt: now,
};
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
function conversation(fields: Partial<Conversation> = {}): Conversation {
  return {
    id,
    projectId: "project",
    title: "Task",
    createdAt: now,
    updatedAt: now,
    messages: [user],
    ...fields,
  };
}

it("commits observation intent with the final message and retains it until durable acknowledgement", async () => {
  let fail = false;
  const unavailable = async (
    _input: unknown,
    perform: () => Promise<unknown>,
  ) => {
    if (fail) throw new Error("disk unavailable");
    return perform();
  };
  const owner = await conversationOwner({
    faults: { runPrepare: unavailable, runCommit: unavailable },
  });
  const service = owner.conversations;
  await service.beginRun(id, "project", user, lifecycle());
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
  fail = true;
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
  const restarted = (await owner.reopen()).conversations;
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

it("establishes the durable first input and starting lifecycle before returning to its caller", async () => {
  const owner = await conversationOwner();
  const service = owner.conversations;
  await service.beginRun(id, "project", user, lifecycle());
  expect(await owner.records.get({ id })).toMatchObject({
    cursor: 1,
    messages: [{ id: "user" }],
  });
  expect(await owner.runs.get(id)).toMatchObject({
    data: {
      run: { runId, status: "starting", startMessageId: "user" },
      inputHistory: { messageCount: 1 },
    },
  });
  expect(await service.listRuns()).toMatchObject([
    { sessionId: id, projectId: "project", runId, status: "starting" },
  ]);
  await expect(
    service.beginRun(
      id,
      "project",
      { ...user, id: "second" },
      {
        ...lifecycle(),
        runId: "00000000-0000-0000-0000-000000000202" as RunId,
      },
    ),
  ).rejects.toThrow("已有任务");
  expect(
    (await service.get(id))?.messages.map((message) => message.id),
  ).toEqual(["user"]);
});

it("reconciles leftover active states without consuming uncertain tool checkpoints", async () => {
  const owner = await conversationOwner({
    seed: [
      conversation({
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
      }),
    ],
  });
  await owner.conversations.interruptActiveRuns();
  const recovered = await owner.conversations.get(id);
  expect(recovered?.run?.status).toBe("interrupted");
  expect(recovered?.toolExecution?.dispatched).toEqual(["call"]);
  expect(recovered?.messages).toHaveLength(1);
});

it("derives terminal catalog projections from run-state rather than mutable record preferences", async () => {
  const owner = await conversationOwner({
    seed: [
      conversation({ run: { ...lifecycle("running"), status: "completed" } }),
    ],
  });
  const record = (await owner.records.get({ id }))!;
  await owner.records.commit({
    id,
    expectedRevision: record.revision,
    patch: {
      preferences: { references: { workflow: { run: { status: "running" } } } },
    },
  });
  await owner.conversations.interruptActiveRuns();
  expect((await owner.conversations.catalog())[0]?.run?.status).toBe(
    "completed",
  );
  expect((await owner.runs.get(id))?.revision).toBe(1);
});

it("settles terminal state, uncertain tool results and partial output through one prepared operation", async () => {
  const owner = await conversationOwner({
    seed: [
      conversation({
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
      }),
    ],
  });
  await owner.conversations.finishRun(
    id,
    "project",
    runId,
    "failed",
    {
      id: "partial",
      role: "assistant",
      content: "Partial output",
      createdAt: now,
      outcome: "failed",
    },
    "provider stopped",
  );
  const result = await owner.conversations.get(id);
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
  const state = (await owner.runs.get(id))!;
  expect(state.pendingCommit).toBeUndefined();
  expect(
    await owner.records.operation(id, state.lastCommit!.operationId),
  ).toEqual(state.lastCommit);
  expect(
    (await owner.records.events({ id })).events.filter(
      (change) => change.operationId === state.lastCommit!.operationId,
    ),
  ).toHaveLength(1);
});

it("discovers durable content and archives its interrupted draft exactly once after real owner restart", async () => {
  const owner = await conversationOwner({
    seed: [
      conversation({
        run: {
          ...lifecycle("running"),
          content: "partial response",
          thinking: "partial thought",
        },
      }),
    ],
  });
  const restarted = await owner.reopen();
  await restarted.conversations.interruptActiveRuns();
  await restarted.conversations.interruptActiveRuns();
  expect(await restarted.conversations.list("project")).toHaveLength(1);
  expect((await restarted.conversations.get(id))?.run?.status).toBe(
    "interrupted",
  );
  expect(
    (await restarted.conversations.get(id))?.messages.at(-1),
  ).toMatchObject({ content: "partial response", outcome: "failed" });
  await restarted.conversations.beginRun(
    id,
    "project",
    { ...user, id: "next", content: "continue" },
    { ...lifecycle(), runId: "00000000-0000-0000-0000-000000000202" as RunId },
  );
  expect((await restarted.conversations.get(id))?.messages).toMatchObject([
    { role: "user", content: "task" },
    { role: "assistant", content: "partial response" },
    { role: "system", content: "", runInterruption: { status: "interrupted" } },
    { role: "user", content: "continue" },
  ]);
});

it("writes streaming drafts without rewriting record history, then archives only the current output boundary", async () => {
  const owner = await conversationOwner();
  await owner.conversations.beginRun(
    id,
    "project",
    { ...user, content: "history".repeat(100000) },
    lifecycle("running"),
  );
  const historyPath = join(
    owner.root,
    "yomni.conversations",
    "records",
    `${id}.jsonl`,
  );
  const history = await readFile(historyPath, "utf8");
  for (let index = 0; index < 10; index++)
    await owner.conversations.updateRunDraft(id, runId, {
      content: `stream ${index}`,
      thinking: "draft thinking",
    });
  expect(await readFile(historyPath, "utf8")).toBe(history);
  expect((await owner.conversations.get(id))?.run?.content).toBe("stream 9");
  await owner.conversations.appendToolTurn(id, [
    { id: "assistant", role: "assistant", content: "stream 9", createdAt: now },
  ]);
  expect((await owner.conversations.get(id))?.run?.content).toBe("");
  await owner.conversations.updateRunDraft(id, runId, {
    content: "next draft",
  });
  const restarted = await owner.reopen();
  expect(
    (await restarted.conversations.get(id))?.messages.at(-1)?.content,
  ).toBe("next draft");
  const catalog = JSON.stringify(await restarted.conversations.catalog());
  expect(catalog).not.toContain("next draft");
  expect(catalog.length).toBeLessThan(1500);
});
