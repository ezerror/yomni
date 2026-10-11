import { expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Conversation, RunId, SessionId } from "@modera/contracts";
import { JsonConversationRepository } from "../apps/desktop/src/main/infrastructure/json-conversation-repository";
import { ConversationService } from "../apps/desktop/src/main/services/conversation-service";
import { JsonlSessionEventStore } from "../apps/desktop/src/main/infrastructure/jsonl-session-event-store";
import { SessionEventJournal } from "@modera/agent-host";

it("erases conversation payloads and streaming drafts while retaining durable cleanup and late-write protection", async () => {
  const root = await mkdtemp(join(tmpdir(), "conversation-erasure-"));
  const id = randomUUID() as SessionId,
    runId = randomUUID() as RunId;
  const message = {
    id: "u",
    role: "user" as const,
    content: "private original",
    createdAt: "now",
  };
  const value: Conversation = {
    id,
    projectId: "p",
    title: "private title",
    createdAt: "now",
    updatedAt: "now",
    messages: [message],
    pendingInputs: [{ ...message, id: "pending", content: "private pending" }],
    contextCheckpoint: {
      version: 1,
      throughMessageId: "u",
      summary: "private summary",
      createdAt: "now",
    },
    toolExecution: {
      version: 1,
      runId,
      assistant: { ...message, role: "assistant" },
      dispatched: [],
      results: [message],
    },
    run: {
      version: 1,
      runId,
      status: "running",
      phase: "model",
      startedAt: "now",
      updatedAt: "now",
      content: "private run",
    },
  };
  try {
    const eventStore = new JsonlSessionEventStore(join(root, "events"));
    const journal = new SessionEventJournal(eventStore);
    const event = {
      sessionId: id,
      runId,
      source: "model" as const,
      type: "message",
      payload: "private event",
    };
    await journal.append(event);
    const repository = new JsonConversationRepository(root, (session) =>
      eventStore.erase(session),
    );
    await repository.save(value);
    await repository.saveRunDraft(id, runId, {
      content: "private stream",
      thinking: "private reasoning",
    });
    const service = new ConversationService(repository);
    await service.delete(id, { owners: ["memory"], forgetDerivedData: true });
    expect(await journal.read(id)).toEqual([]);
    await expect(journal.append(event)).rejects.toThrow("deleted");
    await expect(
      new SessionEventJournal(
        new JsonlSessionEventStore(join(root, "events")),
      ).append(event),
    ).rejects.toThrow("deleted");
    await expect(
      readFile(join(root, "events", `${id}.jsonl`)),
    ).rejects.toMatchObject({ code: "ENOENT" });
    for (const path of [
      join(root, "conversations", `${id}.json`),
      join(root, "index.json"),
    ])
      expect(await readFile(path, "utf8")).not.toContain("private");
    await expect(
      readFile(join(root, "run-drafts", `${id}.json`)),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await repository.saveRunDraft(id, runId, {
      content: "late private stream",
    });
    await service.appendMessage(id, {
      ...message,
      role: "assistant",
      content: "late private result",
    });
    const reopened = new ConversationService(
      new JsonConversationRepository(root),
    );
    expect(await reopened.get(id)).toBeNull();
    expect(await reopened.pendingPluginCleanups()).toMatchObject([
      { sessionId: id, owners: ["memory"], forgetDerivedData: true },
    ]);
    // A retried delete must not replace the original durable cleanup choice.
    await reopened.delete(id, { owners: [], forgetDerivedData: false });
    expect(await reopened.pendingPluginCleanups()).toMatchObject([
      { owners: ["memory"], forgetDerivedData: true },
    ]);
    await reopened.acknowledgePluginCleanup(id, "memory");
    expect(await reopened.pendingPluginCleanups()).toEqual([]);
    expect((await repository.get(id))!.messages).toEqual([]);
    await expect(
      readFile(join(root, "run-drafts", `${id}.json`)),
    ).rejects.toMatchObject({ code: "ENOENT" });
    // Simulate a crash between the tombstone commit and draft unlink.
    await writeFile(
      join(root, "run-drafts", `${id}.json`),
      "private abandoned stream",
    );
    await writeFile(
      join(root, "conversations", `${id}.json`),
      JSON.stringify({ ...value, deletedAt: "before-upgrade" }),
    );
    await new JsonConversationRepository(root, (session) =>
      eventStore.erase(session),
    ).rebuildIndex();
    expect(
      await readFile(join(root, "conversations", `${id}.json`), "utf8"),
    ).not.toContain("private");
    expect(await readFile(join(root, "index.json"), "utf8")).not.toContain(
      "private",
    );
    await expect(
      readFile(join(root, "run-drafts", `${id}.json`)),
    ).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("serializes event deletion with queued appends and retries a failed external purge after restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "conversation-purge-retry-"));
  const id = randomUUID() as SessionId,
    runId = randomUUID() as RunId;
  try {
    const store = new JsonlSessionEventStore(join(root, "events"));
    const event = {
      version: 1 as const,
      sessionId: id,
      runId,
      seq: 1,
      time: "now",
      source: "model" as const,
      type: "message",
      payload: "private",
      previousHash: null,
      hash: "fixture",
    };
    const append = store.append(event);
    const erase = store.erase(id);
    const late = store.append(event);
    const outcomes = await Promise.allSettled([append, erase, late]);
    expect(outcomes.map((item) => item.status)).toEqual([
      "fulfilled",
      "fulfilled",
      "rejected",
    ]);
    expect(await store.list(id)).toEqual([]);
    const repository = new JsonConversationRepository(root, async () => {
      throw new Error("purge unavailable");
    });
    await repository.save({
      id,
      projectId: "p",
      title: "private",
      createdAt: "now",
      updatedAt: "now",
      messages: [],
    });
    await expect(
      new ConversationService(repository).delete(id, {
        owners: ["memory"],
        forgetDerivedData: true,
      }),
    ).rejects.toThrow("purge unavailable");
    expect((await repository.get(id))!.deletedAt).toBeTruthy();
    const reopened = new JsonConversationRepository(root, (session) =>
      store.erase(session),
    );
    await reopened.rebuildIndex();
    expect(
      await new ConversationService(reopened).pendingPluginCleanups(),
    ).toMatchObject([{ owners: ["memory"] }]);
    await expect(
      readFile(join(root, "events", `${id}.jsonl`)),
    ).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
