import { expect, test, vi } from "vitest";
import { conversationWorkspace } from "../src/main/services/conversation-workspace";
import type { ConversationService } from "../src/main/services/conversation-service";

type MockConversation = {
  id: string;
  projectId: string;
  scheduledSource?: { workspace: { path: string; released?: boolean } };
  workspaceBinding?: { resourceId: string; path: string };
  delegationSource?: { parentSessionId: string };
};

function setup() {
  const projects = {
    get: vi.fn((id) => ({
      id,
      name: id,
      source: "builtin" as const,
      path: "project-path",
    })),
    workspacePath: vi.fn((id: string, session?: string) =>
      id === "independent"
        ? session
          ? `session/${session}`
          : undefined
        : "project-path",
    ),
  };
  const conversations = {
    get: vi.fn(
      async (): Promise<MockConversation | null> => ({
        id: "session",
        projectId: "project",
      }),
    ),
    workspaceSession: vi.fn(async () => "parent"),
    resolveWorkspaceResource: vi.fn(
      async (_project: string, _resource: string, path: string) => path,
    ),
  };
  const read = (project = "project", session?: string) =>
    conversationWorkspace(
      projects,
      conversations as unknown as Pick<
        ConversationService,
        "get" | "workspaceSession"
      >,
      project,
      session,
    );
  return { projects, conversations, read };
}

test("workspace projection distinguishes project, inherited independent and task directories without creating them", async () => {
  const f = setup();
  expect(await f.read()).toEqual({
    projectId: "project",
    source: "project",
    path: "project-path",
  });
  expect(await f.read("independent")).toEqual({
    projectId: "independent",
    source: "session",
  });
  f.conversations.get.mockResolvedValue({
    id: "session",
    projectId: "independent",
  });
  expect(await f.read("independent", "session")).toEqual({
    projectId: "independent",
    sessionId: "session",
    source: "session",
    path: "session/parent",
  });
  f.conversations.get.mockResolvedValue({
    id: "session",
    projectId: "independent",
    scheduledSource: { workspace: { path: "task/worktree" } },
  });
  expect(await f.read("independent", "session")).toEqual({
    projectId: "independent",
    sessionId: "session",
    source: "task",
    path: "task/worktree",
  });
  f.conversations.get.mockResolvedValue({
    id: "session",
    projectId: "independent",
    scheduledSource: { workspace: { path: "task/worktree", released: true } },
  });
  expect(await f.read("independent", "session")).toEqual({
    projectId: "independent",
    sessionId: "session",
    source: "task",
  });
});

test("ordinary project delegates retain their own resource snapshot instead of reading the parent's binding", async () => {
  const f = setup();
  f.conversations.get.mockResolvedValue({
    id: "session",
    projectId: "project",
    delegationSource: { parentSessionId: "parent" },
    workspaceBinding: {
      resourceId: "child-snapshot",
      path: "project-child-worktree",
    },
  });
  expect(await f.read("project", "session")).toMatchObject({
    source: "resource",
    resourceId: "child-snapshot",
    path: "project-child-worktree",
  });
  expect(f.conversations.resolveWorkspaceResource).toHaveBeenCalledWith(
    "project",
    "child-snapshot",
    "project-child-worktree",
  );
  expect(f.conversations.get).toHaveBeenCalledTimes(2);
});

test("unknown, deleted, cross-project and removed-during-read sessions cannot provide workspace paths", async () => {
  const f = setup();
  await expect(f.read("other", "session")).rejects.toThrow("unavailable");
  f.conversations.get.mockResolvedValue(null as never);
  await expect(f.read("project", "session")).rejects.toThrow("unavailable");
  f.conversations.get.mockResolvedValueOnce({
    id: "session",
    projectId: "project",
  });
  await expect(f.read("project", "session")).rejects.toThrow("changed");
});
