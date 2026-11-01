import { afterEach, expect, it } from "vitest";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type {
  Conversation,
  ConversationSummary,
  SessionId,
} from "@anypal/contracts";
import { ConversationService } from "../src/main/services/conversation-service";
import { WorkspaceBindingService } from "../src/main/services/workspace-binding-service";
import { conversationWorkspace } from "../src/main/services/conversation-workspace";
import type { ProjectAccess as ProjectService } from "../src/main/projects/project-client";

const temporary: string[] = [];
afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

it("captures any provider's ordinary directory in child runs and keeps it when the parent binding changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-generic-child-workspace-"));
  temporary.push(root);
  const first = join(root, "first"),
    second = join(root, "second");
  await Promise.all([mkdir(first), mkdir(second)]);
  const stored = new Map<SessionId, Conversation>();
  const conversations = new ConversationService({
    list: async () => [...stored.values()],
    get: async (id) => stored.get(id) ?? null,
    save: async (value) => {
      stored.set(value.id, value);
    },
  });
  const projects = {
    get: () => ({
      id: "project",
      name: "Project",
      path: root,
      source: "local",
    }),
    workspacePath: () => root,
  } as unknown as ProjectService;
  const bindings = new WorkspaceBindingService(projects, conversations, {
    resolve: async (id) => ({
      id,
      path: id === "unrelated.resource-a" ? first : second,
      managed: false,
      createdAt: "",
    }),
  });
  conversations.setWorkspaceResourceResolver((projectId, id, path) =>
    bindings.resolveBinding(projectId, id, path),
  );
  const { sessionId } = await bindings.createConversation("project", {
    resourceId: "unrelated.resource-a",
    path: first,
  });
  await conversations.update(sessionId as SessionId, { hidden: true });
  const child = await conversations.createDelegate(
    "project",
    {
      parentSessionId: sessionId as SessionId,
      parentRunId: "run" as never,
      delegationId: "delegation",
      agentId: "reader",
      agentName: "Reader",
      owner: "unrelated.provider",
    } as never,
    {
      prompt: "Read",
      toolIds: [],
      selection: {
        profileId: "api",
        model: "model",
        reasoningEffort: "medium",
      },
      limits: {},
    },
  );
  expect(child.workspaceBinding).toEqual({
    resourceId: "unrelated.resource-a",
    path: first,
  });
  expect(child.hidden).toBe(true);
  await bindings.bind("project", sessionId, {
    resourceId: "different.resource-b",
    path: second,
  });
  expect(
    await conversationWorkspace(projects, conversations, "project", child.id),
  ).toMatchObject({
    source: "resource",
    resourceId: "unrelated.resource-a",
    path: first,
  });
  const { workspaceBinding: _legacy, ...legacy } = stored.get(child.id)!;
  stored.set(child.id, legacy);
  expect(
    await conversationWorkspace(projects, conversations, "project", child.id),
  ).toMatchObject({ resourceId: "different.resource-b", path: second });
});

it("binds a provider-owned directory and protects occupied conversations without registering Git resources", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-workspace-binding-"));
  temporary.push(root);
  const checkout = join(root, "checkout");
  await mkdir(checkout);
  const sessionId = "815701af-5b87-4d4e-a2bb-3596f386c115" as SessionId;
  const stored = new Map<SessionId, Conversation>([
    [
      sessionId,
      {
        id: sessionId,
        projectId: "project",
        title: "Work",
        createdAt: "2026-10-25T00:00:00Z",
        updatedAt: "2026-10-25T00:00:00Z",
        messages: [],
      },
    ],
  ]);
  const conversations = new ConversationService({
    list: async (): Promise<readonly ConversationSummary[]> => [
      ...stored.values(),
    ],
    get: async (id) => stored.get(id) ?? null,
    save: async (value) => {
      stored.set(value.id, value);
    },
  });
  const projects = {
    get: () => ({
      id: "project",
      name: "Project",
      path: root,
      source: "local",
    }),
    workspacePath: () => root,
  } as unknown as ProjectService;
  const bindings = new WorkspaceBindingService(projects, conversations, {
    resolve: async (id) => ({
      id,
      path: checkout,
      managed: false,
      createdAt: "",
    }),
  });
  conversations.setWorkspaceResourceResolver((projectId, id, path) =>
    bindings.resolveBinding(projectId, id, path),
  );
  const resource = { resourceId: "plugin-tree-1", path: checkout };

  await bindings.bind("project", sessionId, resource);
  expect(
    await conversationWorkspace(projects, conversations, "project", sessionId),
  ).toMatchObject({
    source: "resource",
    path: checkout,
    resourceId: resource.resourceId,
  });
  expect(
    await bindings.snapshot("project", [checkout], sessionId),
  ).toMatchObject({
    current: resource,
    usage: [{ sessions: [sessionId], busy: false }],
  });
  await expect(
    bindings.prepareRemoval("project", checkout, "plugin.example"),
  ).rejects.toThrow(/仍有对话使用/);
  stored.set(sessionId, {
    ...stored.get(sessionId)!,
    run: {
      version: 1,
      runId: "run" as never,
      status: "running",
      phase: "model",
      startedAt: "2026-10-25T00:00:00Z",
      updatedAt: "2026-10-25T00:00:00Z",
    },
  });
  await expect(bindings.bind("project", sessionId)).rejects.toThrow(
    /当前任务结束/,
  );
  const { run: _finished, ...idle } = stored.get(sessionId)!;
  stored.set(sessionId, idle);
  bindings.setTerminalGuard((id) => id === sessionId);
  await expect(bindings.bind("project", sessionId)).rejects.toThrow(
    /关闭此对话的终端/,
  );
  bindings.setTerminalGuard(() => false);
  await bindings.bind("project", sessionId);
  await bindings.prepareRemoval("project", checkout, "plugin.example");
  await expect(bindings.bind("project", sessionId, resource)).rejects.toThrow(
    /正在移除/,
  );
  await expect(
    bindings.finishRemoval("project", checkout, "another.plugin"),
  ).rejects.toThrow(/移除状态已改变/);
  await bindings.finishRemoval("project", checkout, "plugin.example");
  expect(
    (await bindings.snapshot("project", [checkout])).usage[0]?.sessions,
  ).toEqual([]);
});
