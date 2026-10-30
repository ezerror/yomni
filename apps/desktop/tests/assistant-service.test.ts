import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AssistantTask,
  Conversation,
  ModelSelection,
  RunId,
  SessionId,
  StartRunInput,
} from "@anypal/contracts";
import {
  AssistantService,
  type AssistantServicePorts,
} from "../src/main/services/assistant-service";
import { AssistantMemoryService } from "../src/main/services/assistant-memory-service";

const roots: string[] = [];
const services: AssistantService[] = [];
const selection: ModelSelection = {
  profileId: "model",
  model: "test-model",
  reasoningEffort: "medium",
};
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.dispose()));
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
  vi.restoreAllMocks();
});

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "pal-assistants-"));
  roots.push(directory);
  let sequence = 0;
  let now = "2026-10-29T08:00:00.000Z";
  const records = new Map<SessionId, Conversation>();
  const busy = new Set<string>();
  const inputs: StartRunInput[] = [];
  const start = vi.fn(async (input: StartRunInput) => {
    inputs.push(structuredClone(input));
    const runId = `run-${++sequence}` as RunId;
    const conversation = records.get(input.sessionId)!;
    records.set(input.sessionId, {
      ...conversation,
      run: {
        version: 1,
        runId,
        status: "running",
        phase: "model",
        startedAt: now,
        updatedAt: now,
      },
    });
    busy.add(input.sessionId);
    return { runId };
  });
  const cancel = vi.fn();
  const appendAssistantResult = vi.fn(
    async (sessionId: SessionId, messageId: string, content: string) => {
      const conversation = records.get(sessionId);
      if (
        !conversation ||
        conversation.messages.some((message) => message.id === messageId)
      )
        return false;
      records.set(sessionId, {
        ...conversation,
        messages: [
          ...conversation.messages,
          { id: messageId, role: "system", content, createdAt: now },
        ],
      });
      return true;
    },
  );
  const ports: AssistantServicePorts = {
    conversations: {
      createAssistant: async (
        projectId,
        assistant,
        title,
        workspaceBinding,
      ) => {
        const id = `session-${++sequence}` as SessionId;
        const conversation: Conversation = {
          id,
          projectId,
          assistant,
          title,
          createdAt: now,
          updatedAt: now,
          messages: [],
          ...(workspaceBinding ? { workspaceBinding } : {}),
          ...(assistant.kind === "task" ? { hidden: true } : {}),
        };
        records.set(id, structuredClone(conversation));
        return structuredClone(conversation);
      },
      get: async (id) =>
        records.has(id) ? structuredClone(records.get(id)!) : null,
      listAssistants: async (id) =>
        structuredClone(
          [...records.values()].filter((item) => item.assistant?.id === id),
        ),
      setWorkspaceBinding: async (id, projectId, binding) => {
        const current = records.get(id)!;
        if (current.projectId !== projectId) throw new Error("wrong project");
        const { workspaceBinding: _previous, ...retained } = current;
        const conversation = {
          ...retained,
          ...(binding ? { workspaceBinding: binding } : {}),
        };
        records.set(id, conversation);
        return structuredClone(conversation);
      },
      appendAssistantResult,
    },
    runs: () => ({ start, cancel, isSessionBusy: (id) => busy.has(id) }),
    selection: vi.fn(async () => selection),
    validateProject: (id) => {
      if (!["project-one", "project-two"].includes(id))
        throw new Error("missing project");
    },
    now: () => now,
    id: () => `identity-${++sequence}`,
  };
  const memory = new AssistantMemoryService(join(directory, "memory"));
  const makeService = async () => {
    const service = new AssistantService(directory, ports, memory);
    services.push(service);
    await service.initialize();
    return service;
  };
  const service = await makeService();
  const complete = async (
    task: AssistantTask,
    content = "Saved task output",
  ) => {
    const conversation = records.get(task.sessionId)!;
    const run = conversation.run!;
    const message = {
      id: `answer-${run.runId}`,
      role: "assistant" as const,
      content,
      createdAt: now,
    };
    records.set(task.sessionId, {
      ...conversation,
      messages: [...conversation.messages, message],
      run: {
        ...run,
        status: "completed",
        content,
        endMessageId: message.id,
        updatedAt: now,
      },
    });
    busy.delete(task.sessionId);
    await service.onRunEvent({
      type: "run.completed",
      sessionId: task.sessionId,
      runId: run.runId,
      message: {
        ...message,
        content: "Notification text is not the saved result",
      },
    });
    return { runId: run.runId, message };
  };
  return {
    directory,
    ports,
    memory,
    service,
    makeService,
    records,
    busy,
    start,
    cancel,
    inputs,
    appendAssistantResult,
    complete,
    setNow: (value: string) => {
      now = value;
    },
  };
}

describe("AssistantService", () => {
  it("dispatches a due check-in once, using the assistant's care instructions and normal result delivery", async () => {
    const { service, memory, inputs, complete, records } = await fixture();
    const assistant = service.list()[0]!;
    const origin = await service.open(assistant.id);
    await memory.request(assistant.id, "document_save", {
      name: "PROACTIVE.md",
      content: "Ask one brief question in Chinese.",
    });
    vi.spyOn(memory, "proactiveDue").mockResolvedValue(true);
    await service.tick();
    const task = (await service.tasks(assistant.id))[0]!;
    expect(task.status).toBe("running");
    expect(inputs[0]?.content).toContain("Ask one brief question in Chinese.");
    await service.tick();
    expect(inputs).toHaveLength(1);
    await complete(task, "今天感觉如何？");
    expect(
      records
        .get(origin.id)
        ?.messages.some((message) =>
          String(message.content).includes("今天感觉如何？"),
        ),
    ).toBe(true);
  });
  it("creates isolated real workspaces and retains their files across renaming, fresh chats and restarts", async () => {
    const { service, makeService, records } = await fixture();
    const first = service.list()[0]!;
    const second = await service.create({
      name: "Research",
      prompt: "Research topics",
    });
    expect((await stat(first.workspacePath)).isDirectory()).toBe(true);
    expect((await stat(second.workspacePath)).isDirectory()).toBe(true);
    expect(first.workspacePath).not.toBe(second.workspacePath);
    await writeFile(join(first.workspacePath, "draft.txt"), "My saved draft");
    await expect(
      stat(join(second.workspacePath, "draft.txt")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    const main = await service.open(first.id);
    const fresh = await service.open(first.id, { fresh: true });
    const legacy = await service.open(first.id, { projectId: "project-one" });
    for (const conversation of [main, fresh, legacy])
      expect(records.get(conversation.id)?.workspaceBinding).toEqual({
        resourceId: `assistant:${first.id}`,
        path: first.workspacePath,
      });
    await service.update({ id: first.id, name: "Renamed" });
    const restored = await makeService();
    expect(restored.get(first.id).workspacePath).toBe(first.workspacePath);
    expect(await readFile(join(first.workspacePath, "draft.txt"), "utf8")).toBe(
      "My saved draft",
    );
  });

  it("migrates legacy chats and queued tasks without moving project files or replaying work", async () => {
    const { service, directory, makeService, records, start } = await fixture();
    const assistant = service.list()[0]!;
    const chat = await service.open(assistant.id, { projectId: "project-one" });
    const task = await service.startTask({
      assistantId: assistant.id,
      originSessionId: chat.id,
      title: "Later",
      prompt: "Do this later",
      at: "2026-10-30T10:00:00Z",
    });
    const projectFile = join(directory, "existing-project-file.txt");
    await writeFile(projectFile, "Existing work");
    for (const id of [chat.id, task.sessionId]) {
      const { workspaceBinding: _binding, ...legacy } = records.get(id)!;
      records.set(id, legacy);
    }
    const state = JSON.parse(
      await readFile(join(directory, "assistants.json"), "utf8"),
    ) as { assistants: Record<string, unknown>[] };
    for (const item of state.assistants) delete item.workspacePath;
    await writeFile(join(directory, "assistants.json"), JSON.stringify(state));
    const restored = await makeService();
    const workspace = restored.get(assistant.id).workspacePath;
    expect((await stat(workspace)).isDirectory()).toBe(true);
    for (const id of [chat.id, task.sessionId])
      expect(records.get(id)).toMatchObject({
        projectId: "project-one",
        workspaceBinding: {
          path: workspace,
          resourceId: `assistant:${assistant.id}`,
        },
      });
    expect((await restored.open(assistant.id)).id).toBe(chat.id);
    expect((await restored.tasks(assistant.id))[0]?.status).toBe("queued");
    expect(start).not.toHaveBeenCalled();
    expect(await readFile(projectFile, "utf8")).toBe("Existing work");
  });

  it("defers a legacy workspace change while an action is pending and explains how to continue", async () => {
    const { service, makeService, records } = await fixture();
    const assistant = service.list()[0]!;
    const chat = await service.open(assistant.id);
    const { workspaceBinding: _binding, ...legacy } = records.get(chat.id)!;
    records.set(chat.id, { ...legacy, pendingInputs: [{} as never] });
    const restored = await makeService();
    expect(records.get(chat.id)?.workspaceBinding).toBeUndefined();
    await expect(restored.prepareWorkspace(chat.id)).rejects.toThrow(
      "Resolve the pending action",
    );
    await expect(restored.open(assistant.id)).rejects.toThrow(
      "Resolve the pending action",
    );
    records.set(chat.id, legacy);
    await restored.prepareWorkspace(chat.id);
    expect(records.get(chat.id)?.workspaceBinding?.path).toBe(
      assistant.workspacePath,
    );
  });

  it("persists separate identities and execution defaults without requiring a model to create them", async () => {
    const { service, makeService, ports } = await fixture();
    const first = service.list()[0]!;
    expect(first.name).toBe("My assistant");
    expect(ports.selection).not.toHaveBeenCalled();
    const second = await service.create({
      name: "Work",
      prompt: "Help with work",
      memoryEnabled: false,
      selection,
      tools: ["read_file"],
      childAgents: [{ source: "roles", id: "reviewer" }],
    });
    await service.update({
      id: first.id,
      name: "Personal",
      prompt: "Remember my preferences",
      selection,
    });
    await service.update({ id: first.id, selection: null });
    const restored = await makeService();
    expect(restored.get(second.id)).toEqual(second);
    expect(restored.get(first.id).selection).toBeUndefined();
    expect(restored.get(first.id).name).toBe("Personal");
    expect(restored.get(second.id).executor).toEqual({
      source: "pal.app-assistants.source",
      id: second.id,
    });
  });

  it("keeps old chats and project ownership while reopening the appropriate main conversation", async () => {
    const { service, makeService, records } = await fixture();
    const assistant = service.list()[0]!;
    const main = await service.open(assistant.id);
    expect((await service.open(assistant.id)).id).toBe(main.id);
    const project = await service.open(assistant.id, {
      projectId: "project-one",
    });
    const fresh = await service.open(assistant.id, {
      fresh: true,
      projectId: "project-two",
    });
    expect(new Set([main.id, project.id, fresh.id]).size).toBe(3);
    expect(records.get(main.id)?.projectId).toBe("independent");
    expect(records.get(project.id)?.projectId).toBe("project-one");
    expect(
      (await service.open(assistant.id, { projectId: "project-one" })).id,
    ).toBe(project.id);
    const restored = await makeService();
    expect((await restored.open(assistant.id)).id).toBe(project.id);
    expect(await restored.conversations(assistant.id)).toHaveLength(3);
    await expect(
      restored.open(assistant.id, { projectId: "missing" }),
    ).rejects.toThrow("missing project");
  });

  it("runs detached tasks while the main chat is busy and returns the saved result to the original chat", async () => {
    const { service, busy, inputs, records, complete, appendAssistantResult } =
      await fixture();
    const assistant = service.list()[0]!;
    const origin = await service.open(assistant.id);
    busy.add(origin.id);
    const task = await service.startTask({
      assistantId: assistant.id,
      originSessionId: origin.id,
      title: "Research",
      prompt: "Investigate this topic",
    });
    expect(task.status).toBe("running");
    expect(inputs[0]?.sessionId).toBe(task.sessionId);
    expect(inputs[0]?.sessionId).not.toBe(origin.id);
    expect(inputs[0]?.executor).toEqual(assistant.executor);
    expect(records.get(task.sessionId)?.assistant).toEqual({
      id: assistant.id,
      kind: "task",
      taskId: task.id,
      originSessionId: origin.id,
    });
    const fresh = await service.open(assistant.id, { fresh: true });
    await complete(task);
    expect(records.get(origin.id)?.messages[0]?.content).toContain(
      "Saved task output",
    );
    expect(records.get(origin.id)?.messages[0]?.content).not.toContain(
      "Notification text",
    );
    expect(records.get(fresh.id)?.messages).toHaveLength(0);
    expect(appendAssistantResult).toHaveBeenCalledOnce();
    expect(await service.conversations(assistant.id)).toHaveLength(2);
  });

  it("deduplicates terminal events and recovers a delivered result whose acknowledgement was lost", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { service, makeService, records, appendAssistantResult, complete } =
      await fixture();
    const assistant = service.list()[0]!;
    const origin = await service.open(assistant.id);
    const task = await service.startTask({
      assistantId: assistant.id,
      originSessionId: origin.id,
      title: "Draft",
      prompt: "Write a draft",
    });
    const append = appendAssistantResult.getMockImplementation()!;
    appendAssistantResult.mockImplementationOnce(async (...args) => {
      await append(...args);
      throw new Error("acknowledgement unavailable");
    });
    const event = await complete(task);
    const restored = await makeService();
    await restored.flushDeliveries();
    await restored.onRunEvent({
      type: "run.completed",
      sessionId: task.sessionId,
      runId: event.runId,
      message: event.message,
    });
    await restored.flushDeliveries();
    expect(records.get(origin.id)?.messages).toHaveLength(1);
    expect(appendAssistantResult).toHaveBeenCalledOnce();
    expect((await restored.tasks(assistant.id))[0]?.result).toBe(
      "Saved task output",
    );
  });

  it("retains a result while the origin is busy and delivers it once the chat is idle", async () => {
    const { service, busy, records, appendAssistantResult, complete } =
      await fixture();
    const assistant = service.list()[0]!;
    const origin = await service.open(assistant.id);
    const append = appendAssistantResult.getMockImplementation()!;
    appendAssistantResult.mockImplementation(async (...args) =>
      busy.has(args[0]) ? false : append(...args),
    );
    busy.add(origin.id);
    const task = await service.startTask({
      assistantId: assistant.id,
      originSessionId: origin.id,
      title: "Background check",
      prompt: "Check updates",
    });
    await complete(task);
    expect(records.get(origin.id)?.messages).toHaveLength(0);
    busy.delete(origin.id);
    await service.flushDeliveries();
    await service.flushDeliveries();
    expect(records.get(origin.id)?.messages).toHaveLength(1);
    expect(appendAssistantResult).toHaveBeenCalledTimes(2);
  });

  it("marks uncertain work interrupted on restart and never automatically repeats it", async () => {
    const { service, makeService, start, records } = await fixture();
    const assistant = service.list()[0]!;
    const origin = await service.open(assistant.id);
    const task = await service.startTask({
      assistantId: assistant.id,
      originSessionId: origin.id,
      title: "Long task",
      prompt: "Continue working",
    });
    await service.dispose();
    const restored = await makeService();
    expect((await restored.tasks(assistant.id))[0]?.status).toBe("interrupted");
    await restored.tick();
    await restored.tick();
    expect(start).toHaveBeenCalledOnce();
    expect(records.get(origin.id)?.messages).toHaveLength(1);
    expect(records.get(task.sessionId)?.run?.status).toBe("running");
  });

  it("dispatches due tasks once and schedules one interval successor after completion", async () => {
    const { service, makeService, setNow, start, complete, records, cancel } =
      await fixture();
    const assistant = service.list()[0]!;
    const origin = await service.open(assistant.id);
    const task = await service.startTask({
      assistantId: assistant.id,
      originSessionId: origin.id,
      title: "Daily check",
      prompt: "Check updates",
      at: "2026-10-29T08:10:00.000Z",
      intervalSeconds: 60,
    });
    expect(task.status).toBe("queued");
    await service.tick();
    expect(start).not.toHaveBeenCalled();
    setNow("2026-10-29T08:10:00.000Z");
    await Promise.all([service.tick(), service.tick()]);
    expect(start).toHaveBeenCalledOnce();
    const current = (await service.tasks(assistant.id)).find(
      (item) => item.id === task.id,
    )!;
    const event = await complete(current);
    await service.onRunEvent({
      type: "run.completed",
      sessionId: task.sessionId,
      runId: event.runId,
      message: event.message,
    });
    expect(await service.tasks(assistant.id)).toHaveLength(2);
    const restored = await makeService();
    setNow("2026-10-29T08:11:00.000Z");
    await restored.tick();
    expect(start).toHaveBeenCalledTimes(2);
    expect(
      (await restored.tasks(assistant.id)).filter(
        (item) => item.status === "running",
      ),
    ).toHaveLength(1);
    const running = (await restored.tasks(assistant.id)).find(
      (item) => item.status === "running",
    )!;
    await restored.cancelTask(task.id);
    expect(cancel).toHaveBeenCalledWith(running.runId);
    const stopped = records.get(running.sessionId)!;
    records.set(running.sessionId, {
      ...stopped,
      run: { ...stopped.run!, status: "cancelled" },
    });
    await restored.onRunEvent({
      type: "run.cancelled",
      sessionId: running.sessionId,
      runId: running.runId!,
    });
    expect(
      (await restored.tasks(assistant.id)).filter(
        (item) => item.status === "running",
      ),
    ).toHaveLength(0);
  });

  it("keeps a committed result when cancellation arrives before its completion event", async () => {
    const { service, records, cancel } = await fixture();
    const assistant = service.list()[0]!;
    const origin = await service.open(assistant.id);
    const task = await service.startTask({
      assistantId: assistant.id,
      originSessionId: origin.id,
      title: "Fast task",
      prompt: "Finish this task",
      intervalSeconds: 60,
    });
    const saved = records.get(task.sessionId)!;
    records.set(task.sessionId, {
      ...saved,
      run: { ...saved.run!, status: "completed", content: "Durable result" },
    });
    await service.cancelTask(task.id);
    expect(cancel).not.toHaveBeenCalled();
    expect(await service.tasks(assistant.id)).toMatchObject([
      { id: task.id, status: "completed", result: "Durable result" },
    ]);
    expect(records.get(origin.id)?.messages[0]?.content).toContain(
      "Durable result",
    );
  });

  it("rejects another assistant's origin and removes only the selected assistant's tasks and memory", async () => {
    const { service, memory, cancel } = await fixture();
    const first = service.list()[0]!;
    const second = await service.create({
      name: "Other",
      prompt: "Other assistant",
    });
    const origin = await service.open(first.id);
    await expect(
      service.startTask({
        assistantId: second.id,
        originSessionId: origin.id,
        title: "Wrong origin",
        prompt: "Work",
      }),
    ).rejects.toThrow("this assistant");
    await memory.upsert(first.id, { text: "Private first note" });
    await memory.upsert(second.id, { text: "Private second note" });
    const task = await service.startTask({
      assistantId: first.id,
      originSessionId: origin.id,
      title: "Work",
      prompt: "Do work",
    });
    await service.remove(first.id);
    expect(cancel).toHaveBeenCalledWith(task.runId);
    expect(await memory.list(first.id)).toEqual([]);
    expect(await memory.list(second.id)).toHaveLength(1);
    expect(service.list()).toEqual([second]);
  });

  it("settles deletion of a running task transcript and stops its recurring schedule", async () => {
    const { service, records, cancel, start, appendAssistantResult } =
      await fixture();
    const assistant = service.list()[0]!;
    const origin = await service.open(assistant.id);
    const task = await service.startTask({
      assistantId: assistant.id,
      originSessionId: origin.id,
      title: "Recurring work",
      prompt: "Do the next step",
      intervalSeconds: 60,
    });
    records.delete(task.sessionId);
    await service.onSessionDeleted(task.sessionId);
    await service.onSessionDeleted(task.sessionId);
    await service.tick();
    expect(cancel).toHaveBeenCalledWith(task.runId);
    expect(await service.tasks(assistant.id)).toMatchObject([
      { id: task.id, status: "interrupted" },
    ]);
    expect(start).toHaveBeenCalledOnce();
    expect(appendAssistantResult).toHaveBeenCalledOnce();
  });

  it("stops queued work when its originating chat disappears before cleanup delivery", async () => {
    const { service, records, start, appendAssistantResult, setNow } =
      await fixture();
    const assistant = service.list()[0]!;
    const origin = await service.open(assistant.id);
    const task = await service.startTask({
      assistantId: assistant.id,
      originSessionId: origin.id,
      title: "Scheduled work",
      prompt: "Check updates",
      intervalSeconds: 60,
      at: "2026-10-29T08:10:00.000Z",
    });
    records.delete(origin.id);
    setNow("2026-10-29T08:10:00.000Z");
    await service.tick();
    await service.onSessionDeleted(origin.id);
    await service.tick();
    expect(await service.tasks(assistant.id)).toMatchObject([
      { id: task.id, status: "cancelled" },
    ]);
    expect(start).not.toHaveBeenCalled();
    expect(appendAssistantResult).not.toHaveBeenCalled();
  });

  it("honors completion winning an origin-deletion cancellation without delivering or creating a successor", async () => {
    const { service, records, cancel, complete, appendAssistantResult } =
      await fixture();
    const assistant = service.list()[0]!;
    const origin = await service.open(assistant.id);
    const task = await service.startTask({
      assistantId: assistant.id,
      originSessionId: origin.id,
      title: "Recurring work",
      prompt: "Check updates",
      intervalSeconds: 60,
    });
    records.delete(origin.id);
    await service.onSessionDeleted(origin.id);
    expect(cancel).toHaveBeenCalledWith(task.runId);
    await complete(task, "Completed before cancellation committed");
    await service.tick();
    expect(await service.tasks(assistant.id)).toMatchObject([
      {
        id: task.id,
        status: "completed",
        result: "Completed before cancellation committed",
      },
    ]);
    expect(appendAssistantResult).not.toHaveBeenCalled();
  });

  it("does not create a periodic successor when completion precedes the origin-deletion lifecycle event", async () => {
    const { service, records, complete, appendAssistantResult } =
      await fixture();
    const assistant = service.list()[0]!;
    const origin = await service.open(assistant.id);
    const task = await service.startTask({
      assistantId: assistant.id,
      originSessionId: origin.id,
      title: "Periodic check",
      prompt: "Check updates",
      intervalSeconds: 1,
    });
    records.delete(origin.id);
    await complete(task, "Saved result");
    await service.onSessionDeleted(origin.id);
    await service.tick();
    expect(await service.tasks(assistant.id)).toMatchObject([
      { id: task.id, status: "completed", result: "Saved result" },
    ]);
    expect(appendAssistantResult).not.toHaveBeenCalled();
  });

  it("preserves malformed persistent data instead of replacing the assistant library", async () => {
    const { directory, ports, memory, service } = await fixture();
    const file = join(directory, "assistants.json");
    const original = await readFile(file, "utf8");
    await service.dispose();
    await writeFile(file, "{broken", "utf8");
    const restored = new AssistantService(directory, ports, memory);
    services.push(restored);
    await expect(restored.initialize()).rejects.toThrow();
    expect(await readFile(file, "utf8")).toBe("{broken");
    await writeFile(file, original, "utf8");
    await restored.initialize();
    expect(restored.list()).toHaveLength(1);
  });
});
