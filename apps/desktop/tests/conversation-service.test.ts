const NOW = "2026-11-01T00:00:00.000Z";
import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { Conversation, RunId, SessionId } from "@anypal/contracts";
import { conversationOwner } from "./fixtures/conversation-owner";

describe("conversation draft lifecycle", () => {
  it("announces a delegated conversation when it is saved, before a run exists", async () => {
    const { conversations: service } = await conversationOwner();
    const created: Conversation[] = [];
    service.onCreated((conversation) => created.push(conversation));
    const child = await service.createDelegate(
      "default",
      {
        owner: "example.agent",
        parentSessionId: randomUUID() as SessionId,
        parentRunId: randomUUID() as RunId,
        parentToolCallId: "call",
        agentId: "researcher",
        agentName: "Researcher",
      },
      {} as never,
    );
    expect(created).toEqual([child]);
    expect(child.run).toBeUndefined();
  });
  it("keeps a creation-time hidden option when the first run commits the draft", async () => {
    const { conversations: service } = await conversationOwner();
    const created: Conversation[] = [];
    service.onCreated((conversation) => created.push(conversation));
    const draft = await service.create("default", { hidden: true });
    expect(created).toHaveLength(0);
    await service.beginRun(
      draft.id,
      "default",
      {
        id: "question",
        role: "user",
        content: "Canvas question",
        createdAt: NOW,
      },
      {
        version: 1,
        runId: randomUUID() as RunId,
        status: "starting",
        phase: "model",
        startedAt: NOW,
        updatedAt: NOW,
      },
    );
    expect((await service.list("default"))[0]?.hidden).toBe(true);
    expect(created.map((conversation) => conversation.id)).toEqual([draft.id]);
    await service.update(draft.id, { hidden: false });
    expect((await service.list("default"))[0]?.hidden).toBe(false);
    expect(created).toHaveLength(1);
  });
  it("titles compiled conversations from the original question without changing model evidence", async () => {
    const { conversations: service } = await conversationOwner();
    const content =
      "Question\n\n[Context: Canvas draft context]\nPrivate evidence";
    const message = {
      id: "question",
      role: "user" as const,
      content,
      contextMode: "compiled" as const,
      contextInput: "Question",
      createdAt: NOW,
    };
    const first = await service.create("default");
    await service.appendMessage(first.id, message, "default");
    expect((await service.get(first.id))?.title).toBe("Question");
    expect((await service.get(first.id))?.messages[0]?.content).toBe(content);
    const second = await service.create("default");
    await service.beginRun(second.id, "default", message, {
      version: 1,
      runId: randomUUID() as RunId,
      status: "starting",
      phase: "model",
      startedAt: NOW,
      updatedAt: NOW,
    });
    expect((await service.get(second.id))?.title).toBe("Question");
    expect((await service.get(second.id))?.messages[0]?.content).toBe(content);
  });
  it("persists task provenance and rejects rebinding a conversation to another task", async () => {
    const owner = await conversationOwner();
    const service = owner.conversations;
    const conversation = await service.create("independent");
    const source = {
      owner: "example.schedule",
      taskId: "task",
      workbenchId: "workbench",
      projectId: "default",
      conversationMode: "native" as const,
      presentation: {
        label: "Project task",
        icon: "workflow" as const,
        panel: { id: "example.canvas", resource: "flow-1" },
      },
    };
    await service.setScheduledSource(conversation.id, source);
    expect((await service.get(conversation.id))?.scheduledSource).toEqual(
      source,
    );
    await expect(
      service.setScheduledSource(conversation.id, {
        ...source,
        owner: "other",
      }),
    ).rejects.toThrow();
    await expect(
      service.setScheduledSource(conversation.id, {
        ...source,
        taskId: "other",
      }),
    ).rejects.toThrow();
    await expect(
      service.setScheduledSource(conversation.id, {
        ...source,
        workbenchId: "other",
      }),
    ).rejects.toThrow();
    await expect(
      service.setScheduledSource(conversation.id, {
        ...source,
        projectId: "other",
      }),
    ).rejects.toThrow();
    await expect(
      service.setScheduledSource(conversation.id, {
        ...source,
        presentation: { label: "Another task", icon: "workflow" },
      }),
    ).rejects.toThrow("another scheduled task");
    await expect(
      service.setScheduledSource(conversation.id, {
        ...source,
        presentation: {
          ...source.presentation,
          panel: { id: "example.canvas", resource: "flow-2" },
        },
      }),
    ).rejects.toThrow("another scheduled task");
    await expect(
      service.setScheduledSource(conversation.id, {
        ...source,
        presentation: {
          ...source.presentation,
          panel: { id: "", resource: "flow-1" },
        },
      }),
    ).rejects.toThrow("Invalid task conversation presentation");
    const { conversationMode: _mode, ...workbenchSource } = source;
    await expect(
      service.setScheduledSource(conversation.id, workbenchSource),
    ).rejects.toThrow("presentation mode");
    const legacy = await service.create("independent");
    await service.setScheduledSource(legacy.id, workbenchSource);
    expect(
      (await service.get(legacy.id))?.scheduledSource?.conversationMode,
    ).toBeUndefined();
    await service.appendMessage(
      legacy.id,
      {
        id: "old-question",
        role: "user",
        content: "Original task history",
        createdAt: NOW,
      },
      "independent",
    );
    const beforeMigration = (await service.get(legacy.id))!;
    await expect(
      service.setScheduledSource(legacy.id, { ...source, owner: "foreign" }),
    ).rejects.toThrow("another scheduled task");
    const busy = await owner.runs.get(legacy.id);
    await owner.runs.commit({
      sessionId: legacy.id,
      expectedRevision: busy?.revision ?? 0,
      data: {
        run: {
          version: 1,
          runId: randomUUID() as RunId,
          status: "running",
          phase: "model",
          startedAt: NOW,
          updatedAt: NOW,
        },
        pendingInputs: [],
        pendingObservations: [],
      },
    });
    const beforeBusyMigration = await service.get(legacy.id);
    await expect(service.setScheduledSource(legacy.id, source)).rejects.toThrow(
      "Stop the current run",
    );
    expect(await service.get(legacy.id)).toEqual(beforeBusyMigration);
    const afterBusy = (await owner.runs.get(legacy.id))!;
    await owner.runs.commit({
      sessionId: legacy.id,
      expectedRevision: afterBusy.revision,
      data: { pendingInputs: [], pendingObservations: [] },
    });
    await service.setScheduledSource(legacy.id, source);
    const {
      recordRevision: _recordRevision,
      runRevision: _runRevision,
      updatedAt: _updatedAt,
      ...preserved
    } = beforeMigration;
    expect(await service.get(legacy.id)).toMatchObject({
      ...preserved,
      scheduledSource: source,
    });
    await service.setScheduledSource(legacy.id, source);
    await expect(
      service.setScheduledSource(legacy.id, workbenchSource),
    ).rejects.toThrow("presentation mode");
    const ordinary = await service.create("independent");
    await service.appendMessage(
      ordinary.id,
      {
        id: "private",
        role: "user",
        content: "private history",
        createdAt: NOW,
      },
      "independent",
    );
    await expect(
      service.setScheduledSource(ordinary.id, source),
    ).rejects.toThrow("fresh conversation");
  });
  it("discards only unsaved drafts for the removed project", async () => {
    const owner = await conversationOwner();
    const service = owner.conversations;
    const removed = await service.create("removed");
    const retained = await service.create("retained");
    await service.discardDrafts("removed");
    expect(await service.get(removed.id)).toBeNull();
    expect(await service.get(retained.id)).toMatchObject({
      projectId: "retained",
    });
    expect(await owner.records.list()).toEqual([]);
  });
  it("atomically clears observation intents on deletion and does not revive them on a late acknowledgement", async () => {
    const id = randomUUID() as SessionId;
    const runId = randomUUID() as RunId;
    const initial: Conversation = {
      id,
      projectId: "project",
      title: "source",
      createdAt: NOW,
      updatedAt: NOW,
      messages: [],
      pendingObservations: [
        {
          runId,
          startMessageId: "u",
          endMessageId: "a",
          selection: {
            profileId: "profile",
            model: "model",
            reasoningEffort: "none",
          },
        },
      ],
    };
    let failSave = true;
    const owner = await conversationOwner({
      seed: [initial],
      faults: {
        recordRemove: async (_input, perform) => {
          if (failSave) throw new Error("disk unavailable");
          return perform();
        },
      },
    });
    const service = owner.conversations;
    await expect(service.delete(id)).rejects.toThrow("disk unavailable");
    expect(
      (await owner.records.get({ id, includeDeleted: true }))?.deletedAt,
    ).toBeUndefined();
    expect(await service.pendingObservationIntents()).toHaveLength(1);
    failSave = false;
    await service.delete(id);
    expect(
      (await owner.records.get({ id, includeDeleted: true }))?.deletedAt,
    ).toBeTruthy();
    expect(await owner.runs.get(id)).toBeNull();
    const reopenedOwner = await owner.reopen();
    const reopened = reopenedOwner.conversations;
    expect(await reopened.pendingObservationIntents()).toEqual([]);
    await reopened.acknowledgeObservation(id, "project", runId);
    expect(await reopened.get(id)).toBeNull();
    expect(await reopenedOwner.runs.get(id)).toBeNull();
  });

  it("keeps empty drafts out of storage and commits the first message exactly once", async () => {
    const owner = await conversationOwner();
    const service = owner.conversations;
    const drafts = await Promise.all([
      service.create("default"),
      service.create("default"),
    ]);
    expect(await service.list("default")).toEqual([]);
    const id = drafts[0]!.id;
    await service.appendMessage(
      id,
      {
        id: "u1",
        role: "user",
        content: "首条消息",
        createdAt: "2026-09-10T00:00:00Z",
      },
      "default",
    );
    await service.appendMessage(id, {
      id: "a1",
      role: "assistant",
      content: "回答",
      createdAt: "2026-09-10T00:00:01Z",
    });
    expect(await service.list("default")).toHaveLength(1);
    expect(await service.list("other")).toHaveLength(0);
    await expect(
      service.appendMessage(
        id,
        { id: "wrong", role: "user", content: "wrong project", createdAt: "" },
        "other",
      ),
    ).rejects.toThrow("对话不属于该项目");
    expect(await service.get(id)).toMatchObject({
      title: "首条消息",
      messages: [{ id: "u1" }, { id: "a1" }],
    });
    expect(await service.get(drafts[1]!.id)).toMatchObject({
      messages: [],
      projectId: "default",
    });
    await expect(
      service.appendMessage(drafts[1]!.id, {
        id: "a2",
        role: "assistant",
        content: "orphan",
        createdAt: "",
      }),
    ).rejects.toThrow();
    expect(await owner.records.list()).toHaveLength(1);
    await service.saveContextCheckpoint(id, {
      version: 1,
      throughMessageId: "a1",
      summary: "handoff",
      createdAt: NOW,
    });
    const reopened = (await owner.reopen()).conversations;
    expect(await reopened.get(id)).toMatchObject({
      contextCheckpoint: { summary: "handoff" },
      messages: [{ id: "u1" }, { id: "a1" }],
    });
    await reopened.delete(id);
    await reopened.saveContextCheckpoint(id, {
      version: 1,
      throughMessageId: "a1",
      summary: "late",
      createdAt: NOW,
    });
    expect(await reopened.get(id)).toBeNull();
  });
});
