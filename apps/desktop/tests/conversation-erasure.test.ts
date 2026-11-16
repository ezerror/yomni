import { expect, it } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { Conversation, RunId, SessionId } from "@yomni/contracts";
import { SessionEventJournal } from "@yomni/agent-host";
import { conversationOwner } from "./fixtures/conversation-owner";

const NOW = "2026-11-01T00:00:00.000Z";

it("erases conversation payloads and streaming drafts while retaining durable cleanup and late-write protection", async () => {
  const id = randomUUID() as SessionId,
    runId = randomUUID() as RunId;
  const message = {
    id: "u",
    role: "user" as const,
    content: "private original",
    createdAt: NOW,
  };
  const value: Conversation = {
    id,
    projectId: "p",
    title: "private title",
    createdAt: NOW,
    updatedAt: NOW,
    messages: [message],
    pendingInputs: [{ ...message, id: "pending", content: "private pending" }],
    contextCheckpoint: {
      version: 1,
      throughMessageId: "u",
      summary: "private summary",
      createdAt: NOW,
    },
    toolExecution: {
      version: 1,
      runId,
      assistant: {
        ...message,
        id: "tool-round",
        role: "assistant",
        toolCalls: [{ id: "call", name: "write", input: {} }],
      },
      dispatched: ["call"],
      results: [{ ...message, role: "tool", toolCallId: "call" }],
    },
    run: {
      version: 1,
      runId,
      status: "running",
      phase: "model",
      startedAt: NOW,
      updatedAt: NOW,
      content: "private run",
    },
  };
  const owner = await conversationOwner({ seed: [value] });
  const service = owner.conversations;
  const journal = new SessionEventJournal(owner.runs.journal);
  const event = {
    sessionId: id,
    runId,
    source: "model" as const,
    type: "message",
    payload: "private event",
  };
  await journal.append(event);
  await service.updateRunDraft(id, runId, {
    content: "private stream",
    thinking: "private reasoning",
  });
  await service.delete(id, { owners: ["memory"], forgetDerivedData: true });
  expect(await journal.read(id)).toEqual([]);
  await expect(journal.append(event)).rejects.toThrow("deleted");
  const recordsPath = join(owner.root, "yomni.conversations", "records");
  const runsPath = join(owner.root, "yomni.run-state", "state");
  const recordPayload = join(recordsPath, id + ".jsonl");
  const runPayload = join(runsPath, id + ".state.json");
  const eventPayload = join(runsPath, id + ".events.jsonl");
  for (const path of [recordPayload, runPayload, eventPayload]) {
    await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
  }
  for (const path of [
    join(recordsPath, id + ".deleted.json"),
    join(runsPath, id + ".deleted.json"),
    join(owner.root, "yomni.conversation-workflow", "workflow", "deletions.json"),
  ]) {
    expect(await readFile(path, "utf8")).not.toContain("private");
  }
  await expect(
    service.updateRunDraft(id, runId, { content: "late private stream" }),
  ).rejects.toThrow();
  await service.appendMessage(id, {
    ...message,
    role: "assistant",
    content: "late private result",
  });
  let reopened = await owner.reopen();
  expect(await reopened.conversations.get(id)).toBeNull();
  expect(await reopened.conversations.pendingPluginCleanups()).toEqual([
    {
      sessionId: id,
      projectId: "p",
      owners: ["memory"],
      forgetDerivedData: true,
    },
  ]);
  await expect(
    new SessionEventJournal(reopened.runs.journal).append(event),
  ).rejects.toThrow("deleted");
  // A retried delete must not replace the original durable cleanup choice.
  await reopened.conversations.delete(id, {
    owners: [],
    forgetDerivedData: false,
  });
  expect(await reopened.conversations.pendingPluginCleanups()).toMatchObject([
    { owners: ["memory"], forgetDerivedData: true },
  ]);
  await reopened.conversations.acknowledgePluginCleanup(id, "memory");
  expect(await reopened.conversations.pendingPluginCleanups()).toEqual([]);
  expect(
    (await reopened.records.get({ id, includeDeleted: true }))?.messages,
  ).toEqual([]);
  await reopened.close();
  // Simulate a crash after deletion markers became durable but before payload unlink.
  await writeFile(recordPayload, "private abandoned record");
  await writeFile(runPayload, "private abandoned stream");
  await writeFile(eventPayload, "private abandoned event");
  reopened = await reopened.reopen();
  expect(await reopened.conversations.get(id)).toBeNull();
  expect(await reopened.runs.get(id)).toBeNull();
  for (const path of [recordPayload, runPayload, eventPayload]) {
    await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
  }
});

it("serializes event deletion with queued appends and retries a failed run-owner purge after restart", async () => {
  const owner = await conversationOwner();
  const id = randomUUID() as SessionId,
    runId = randomUUID() as RunId;
  const payload = {
    version: 1 as const,
    seq: 1,
    time: NOW,
    sessionId: id,
    runId,
    source: "model" as const,
    type: "message",
    payload: "private",
    previousHash: null,
  };
  const event = {
    ...payload,
    hash: createHash("sha256").update(JSON.stringify(payload)).digest("hex"),
  };
  const outcomes = await Promise.allSettled([
    owner.runs.journal.append(event),
    owner.runs.erase(id),
    owner.runs.journal.append(event),
  ]);
  expect(outcomes.map((item) => item.status)).toEqual([
    "fulfilled",
    "fulfilled",
    "rejected",
  ]);
  expect(await owner.runs.journal.list(id)).toEqual([]);

  let rejectPurge = true;
  const first = await conversationOwner({
    faults: {
      runErase: async (_input, perform) => {
        if (rejectPurge) throw new Error("purge unavailable");
        return perform();
      },
    },
  });
  const record = await first.records.create({
    title: "private",
    projectId: "p",
  });
  const sessionId = record.id as SessionId;
  const journal = new SessionEventJournal(first.runs.journal);
  await journal.append({
    sessionId,
    runId,
    source: "model",
    type: "message",
    payload: "private",
  });
  await expect(
    first.conversations.delete(sessionId, {
      owners: ["memory"],
      forgetDerivedData: true,
    }),
  ).rejects.toThrow("purge unavailable");
  expect(
    (await first.records.get({ id: sessionId, includeDeleted: true }))
      ?.deletedAt,
  ).toBeTruthy();
  expect(await first.conversations.pendingPluginCleanups()).toMatchObject([
    { owners: ["memory"] },
  ]);
  rejectPurge = false;
  const recovered = await first.reopen();
  expect(await recovered.runs.journal.list(sessionId)).toEqual([]);
  expect(await recovered.conversations.pendingPluginCleanups()).toMatchObject([
    { owners: ["memory"] },
  ]);
  await expect(
    readFile(
      join(
        recovered.root,
        "yomni.run-state",
        "state",
        sessionId + ".events.jsonl",
      ),
    ),
  ).rejects.toMatchObject({ code: "ENOENT" });
});
