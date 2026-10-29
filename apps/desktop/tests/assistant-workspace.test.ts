import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Conversation, RunId, SessionId } from "@anypal/contracts";
import { AssistantService } from "../src/main/services/assistant-service";
import { AssistantMemoryService } from "../src/main/services/assistant-memory-service";
import { ConversationService } from "../src/main/services/conversation-service";
import { WorkspaceBindingService } from "../src/main/services/workspace-binding-service";
import { conversationWorkspace } from "../src/main/services/conversation-workspace";
import type { ProjectService } from "../src/main/projects/project-service";

const roots: string[] = [];
const services: AssistantService[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.dispose()));
  await Promise.all(
    roots.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

it("binds chats, detached tasks and child agents before creation hooks and writes their outputs in the same real workspace", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-assistant-workspace-"));
  roots.push(root);
  const records = new Map<SessionId, Conversation>();
  const conversations = new ConversationService({
    list: async () => [...records.values()],
    get: async (id) => records.get(id) ?? null,
    save: async (conversation) => {
      records.set(conversation.id, structuredClone(conversation));
    },
  });
  const projects = {
    get: (id: string) => ({ id, name: id, path: "", source: "builtin" }),
    workspacePath: vi.fn(() => "wrong-session-directory"),
  } as unknown as ProjectService;
  const bindings = new WorkspaceBindingService(projects, conversations);
  conversations.setWorkspaceResourceResolver((project, resource, path) =>
    bindings.resolveBinding(project, resource, path),
  );
  const created: Conversation[] = [];
  conversations.onCreated((conversation) =>
    created.push(structuredClone(conversation)),
  );
  let service: AssistantService;
  const starts: string[] = [];
  service = new AssistantService(
    join(root, "assistants"),
    {
      conversations,
      runs: () => ({
        start: async (input) => {
          // This is awaited from the service's task queue, as in the real host.
          await service.prepareWorkspace(input.sessionId);
          const workspace = await conversationWorkspace(
            projects,
            conversations,
            input.projectId,
            input.sessionId,
          );
          starts.push(workspace.path!);
          await writeFile(
            join(workspace.path!, "task-result.txt"),
            "Task output",
          );
          return { runId: "task-run" as RunId };
        },
        cancel: () => {},
        isSessionBusy: () => false,
      }),
      selection: async () => ({
        profileId: "profile",
        model: "model",
        reasoningEffort: "default",
      }),
      validateProject: () => {},
    },
    new AssistantMemoryService(join(root, "memory")),
  );
  services.push(service);
  await service.initialize();
  const assistant = service.list()[0]!;
  const chat = await service.open(assistant.id);
  const task = await service.startTask({
    assistantId: assistant.id,
    originSessionId: chat.id,
    title: "Write output",
    prompt: "Write task-result.txt",
  });
  const child = await conversations.createDelegate(
    "independent",
    {
      owner: "example.agent",
      parentSessionId: chat.id,
      parentRunId: "parent-run" as RunId,
      parentToolCallId: "call",
      agentId: "writer",
      agentName: "Writer",
    },
    {} as never,
  );
  for (const conversation of [chat, records.get(task.sessionId)!, child]) {
    expect(
      created.find((item) => item.id === conversation.id)?.workspaceBinding,
    ).toEqual({
      resourceId: `assistant:${assistant.id}`,
      path: assistant.workspacePath,
    });
    await service.prepareWorkspace(conversation.id);
    expect(
      await conversationWorkspace(
        projects,
        conversations,
        "independent",
        conversation.id,
      ),
    ).toMatchObject({ source: "resource", path: assistant.workspacePath });
  }
  expect(starts).toEqual([assistant.workspacePath]);
  expect(
    await readFile(join(assistant.workspacePath, "task-result.txt"), "utf8"),
  ).toBe("Task output");
  expect(projects.workspacePath).not.toHaveBeenCalled();
  // Older delegated sessions without a copied binding still inherit the parent.
  const { workspaceBinding: _binding, ...legacyChild } = records.get(child.id)!;
  records.set(child.id, legacyChild);
  expect(
    (
      await conversationWorkspace(
        projects,
        conversations,
        "independent",
        child.id,
      )
    ).path,
  ).toBe(assistant.workspacePath);

  const projectChat = await conversations.create("ordinary-project");
  await conversations.setWorkspaceBinding(projectChat.id, "ordinary-project", {
    resourceId: "ordinary-resource",
    path: root,
  });
  const ordinaryChild = await conversations.createDelegate(
    "ordinary-project",
    {
      ...child.delegationSource!,
      parentSessionId: projectChat.id,
    },
    {} as never,
  );
  expect(ordinaryChild.assistant).toBeUndefined();
  expect(ordinaryChild.workspaceBinding).toBeUndefined();
});
