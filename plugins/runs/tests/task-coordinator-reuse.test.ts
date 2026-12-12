import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { ConversationWorkflowSnapshot } from "@yomni/contracts/conversation-workflow";
import { TaskCoordinator } from "../src/task-coordinator";

it("a reusable task recovers one conversation and cannot recover a different owner or project", async () => {
  const docs = new Map<string, ConversationWorkflowSnapshot>();
  const workspace = { id: randomUUID(), path: "/project" };
  let created = 0;
  const update = (id: string, patch: object) => {
    docs.set(id, { ...docs.get(id)!, ...patch });
  };
  const workflow = {
    catalog: async () => [...docs.values()],
    get: async (id: string) => docs.get(id),
    create: async (projectId: string) => {
      created++;
      const doc = {
        id: randomUUID(),
        projectId,
        title: "",
        messages: [],
      } as unknown as ConversationWorkflowSnapshot;
      docs.set(doc.id, doc);
      return doc;
    },
    setWorkspaceBinding: async (
      id: string,
      _project: string,
      workspaceBinding: object,
    ) => update(id, { workspaceBinding }),
    update: async (id: string, patch: object) => update(id, patch),
    setScheduledSource: async (id: string, scheduledSource: object) =>
      update(id, { scheduledSource }),
  };
  const models = {
    resolve: async () => ({
      enabled: true,
      purpose: "chat",
      models: ["model"],
      defaultModel: "model",
    }),
  };
  const runs = {
    withIdleSessions: async (_: string[], run: () => Promise<unknown>) => run(),
  };
  const allocator = {
    allocate: async () => workspace,
    resolve: async () => workspace,
  };
  const make = () =>
    new TaskCoordinator(
      workflow as never,
      models as never,
      runs as never,
      () => allocator as never,
      () => undefined,
    );
  const target = {
    projectId: "one",
    sessionId: "",
    selection: {
      profileId: "local",
      model: "model",
      reasoningEffort: "default" as const,
    },
  };
  const source = {
    taskId: "attempt-1",
    workbenchId: "workbench",
    reuseSession: true,
    conversationMode: "native" as const,
  };
  const coordinator = make();
  const start = () =>
    coordinator.prepare("example", target, "Task", true, source);
  const [a, b] = await Promise.all([start(), start()]);
  expect(a.sessionId).toBe(b.sessionId);
  expect(created).toBe(1);
  expect(
    (await make().prepare("example", target, "Task", true, source)).sessionId,
  ).toBe(a.sessionId);
  expect(
    (await make().prepare("other", target, "Task", true, source)).sessionId,
  ).not.toBe(a.sessionId);
  expect(
    (
      await make().prepare(
        "example",
        { ...target, projectId: "two" },
        "Task",
        true,
        source,
      )
    ).sessionId,
  ).not.toBe(a.sessionId);
  expect(created).toBe(3);
});
