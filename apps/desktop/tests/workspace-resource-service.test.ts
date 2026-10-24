import { afterEach, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type {
  Conversation,
  ConversationSummary,
  SessionId,
} from "@pal/contracts";
import { ConversationService } from "../src/main/services/conversation-service";
import { WorkspaceResourceService } from "../src/main/services/workspace-resource-service";
import { conversationWorkspace } from "../src/main/services/conversation-workspace";
import type { ProjectService } from "../src/main/projects/project-service";

const temporary: string[] = [];
afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});
const git = (path: string, ...args: string[]) =>
  execFileSync("git", ["-C", path, ...args], {
    encoding: "utf8",
    windowsHide: true,
  });

it("binds a registered worktree to the run workspace and protects it until the conversation releases it", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-workspace-resource-"));
  temporary.push(root);
  const source = join(root, "source");
  const checkout = join(root, "checkout");
  git(root, "init", source);
  git(source, "config", "user.name", "Workspace test");
  git(source, "config", "user.email", "workspace@example.invalid");
  git(source, "commit", "--allow-empty", "-m", "initial");
  git(source, "worktree", "add", "--detach", checkout, "HEAD");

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
      path: source,
      source: "local",
    }),
    workspacePath: () => source,
  } as unknown as ProjectService;
  const resources = new WorkspaceResourceService(
    join(root, "resources.json"),
    projects,
    conversations,
  );
  await resources.initialize();
  conversations.setWorkspaceResourceResolver((projectId, id, path) =>
    resources.resolveBinding(projectId, id, path),
  );

  const resource = await resources.register(
    { projectId: "project", path: checkout, label: "Feature" },
    "plugin.example",
  );
  expect(resource.status).toBe("ready");
  expect(
    (
      await resources.register(
        { projectId: "project", path: checkout, label: "Feature" },
        "plugin.example",
      )
    ).id,
  ).toBe(resource.id);
  await resources.bind("project", sessionId, resource.id);
  expect(
    await conversationWorkspace(projects, conversations, "project", sessionId),
  ).toMatchObject({
    source: "resource",
    path: checkout,
    resourceId: resource.id,
  });
  await expect(
    resources.prepareRemoval("project", resource.id, "plugin.example"),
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
  await expect(resources.bind("project", sessionId)).rejects.toThrow(
    /当前任务结束/,
  );
  const { run: _finished, ...idle } = stored.get(sessionId)!;
  stored.set(sessionId, idle);
  resources.setTerminalGuard((id) => id === sessionId);
  await expect(resources.bind("project", sessionId)).rejects.toThrow(
    /关闭此对话的终端/,
  );
  resources.setTerminalGuard(() => false);
  await resources.bind("project", sessionId);
  await resources.prepareRemoval("project", resource.id, "plugin.example");
  await expect(
    resources.bind("project", sessionId, resource.id),
  ).rejects.toThrow(/正在移除/);
  await resources.finishRemoval("project", resource.id, "plugin.example");
  expect(await resources.list("project")).toEqual([]);
});
