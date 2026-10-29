import { afterEach, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ChatMessage,
  Conversation,
  ConversationExecutionBinding,
  RunId,
  RunLifecycle,
  SessionId,
} from "@anypal/contracts";
import { ConversationService } from "../src/main/services/conversation-service";
import { JsonConversationRepository } from "../src/main/infrastructure/json-conversation-repository";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});
const now = "2026-10-29T10:00:00Z";
const message = (id: string): ChatMessage => ({
  id,
  role: "user",
  content: id,
  createdAt: now,
});
const run = (id: string): RunLifecycle => ({
  version: 1,
  runId: id as RunId,
  status: "starting",
  phase: "model",
  startedAt: now,
  updatedAt: now,
});
const binding = (revision: string): ConversationExecutionBinding => ({
  reference: { source: "roles", id: "assistant" },
  owner: "roles",
  name: "Assistant",
  kind: "agent",
  revision,
  execution: {
    prompt: revision,
    toolIds: [],
    selection: {
      profileId: "profile",
      model: "test",
      reasoningEffort: "default",
    },
    limits: {},
  },
  members: [],
});
function memoryService() {
  const records = new Map<SessionId, Conversation>();
  const service = new ConversationService({
    list: async () => [...records.values()],
    get: async (id) => records.get(id) ?? null,
    save: async (value) => {
      records.set(value.id, structuredClone(value));
    },
  });
  return { records, service };
}

it("retains assistant ownership in a new disk index and in a chat branch", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pal-assistant-history-"));
  directories.push(directory);
  const service = new ConversationService(
    new JsonConversationRepository(directory),
  );
  const chat = await service.createAssistant(
    "independent",
    { id: "personal", kind: "chat" },
    "My assistant",
  );
  await service.appendMessage(chat.id, message("question"), "independent");
  const reopened = new ConversationService(
    new JsonConversationRepository(directory),
  );
  expect((await reopened.listAssistants("personal"))[0]?.assistant).toEqual({
    id: "personal",
    kind: "chat",
  });
  const branch = await reopened.fork(
    chat.id,
    "independent",
    "question",
    async () => {
      throw new Error("No attachments expected");
    },
    async () => {},
  );
  expect(branch.assistant).toEqual(chat.assistant);
  expect(
    (await reopened.listAssistants("personal")).map((item) => item.id).sort(),
  ).toEqual([chat.id, branch.id].sort());
});

it("refreshes assistant execution defaults on new runs while project conversations keep their snapshot", async () => {
  const { service } = memoryService();
  const assistant = await service.createAssistant(
    "independent",
    { id: "personal", kind: "chat" },
    "Assistant",
  );
  const project = await service.create("project");
  for (const chat of [assistant, project]) {
    await service.beginRun(
      chat.id,
      chat.projectId,
      message("first"),
      run("first"),
      undefined,
      undefined,
      binding("first"),
    );
    await service.finishRun(
      chat.id,
      chat.projectId,
      "first" as RunId,
      "completed",
    );
    await service.beginRun(
      chat.id,
      chat.projectId,
      message("second"),
      run("second"),
      undefined,
      undefined,
      binding("second"),
    );
  }
  expect((await service.get(assistant.id))?.executionBinding?.revision).toBe(
    "second",
  );
  expect((await service.get(project.id))?.executionBinding?.revision).toBe(
    "first",
  );
});

it("defers task delivery until the chat is idle and deduplicates its durable receipt", async () => {
  const { service } = memoryService();
  const chat = await service.createAssistant(
    "independent",
    { id: "personal", kind: "chat" },
    "Assistant",
  );
  await service.beginRun(
    chat.id,
    chat.projectId,
    message("question"),
    run("chat"),
  );
  expect(
    await service.appendAssistantResult(chat.id, "receipt", "Task result"),
  ).toBe(false);
  await service.finishRun(
    chat.id,
    chat.projectId,
    "chat" as RunId,
    "completed",
  );
  expect(
    await service.appendAssistantResult(chat.id, "receipt", "Task result"),
  ).toBe(true);
  expect(
    await service.appendAssistantResult(chat.id, "receipt", "Task result"),
  ).toBe(true);
  expect(
    (await service.get(chat.id))?.messages.filter(
      (item) => item.id === "receipt",
    ),
  ).toHaveLength(1);
});

it("releases removed project context without deleting history or changing a live run route", async () => {
  const { service } = memoryService();
  const idle = await service.createAssistant(
    "project",
    { id: "personal", kind: "chat" },
    "Idle",
  );
  const active = await service.createAssistant(
    "project",
    { id: "personal", kind: "task" },
    "Active",
  );
  await service.appendMessage(idle.id, message("history"), "project");
  await service.beginRun(active.id, "project", message("working"), run("work"));
  await service.detachAssistantProject("project");
  expect((await service.get(idle.id))?.projectId).toBe("independent");
  expect((await service.get(idle.id))?.messages).toHaveLength(1);
  expect((await service.get(active.id))?.projectId).toBe("project");
  await service.finishRun(active.id, "project", "work" as RunId, "completed");
  await service.detachAssistantProject("project");
  expect((await service.get(active.id))?.projectId).toBe("independent");
});
