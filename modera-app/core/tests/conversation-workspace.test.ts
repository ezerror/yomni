import { expect, test, vi } from "vitest";
import { conversationWorkspace } from "../apps/desktop/src/main/services/conversation-workspace";
import type { ConversationService } from "../apps/desktop/src/main/services/conversation-service";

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
    get: vi.fn(async () => ({ id: "session", projectId: "project" })),
    workspaceSession: vi.fn(async () => "parent"),
    scheduledWorkspace: vi.fn(async () => undefined),
  };
  const read = (project = "project", session?: string) =>
    conversationWorkspace(
      projects,
      conversations as unknown as Pick<
        ConversationService,
        "get" | "workspaceSession" | "scheduledWorkspace"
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
  f.conversations.scheduledWorkspace.mockResolvedValue({
    path: "task/worktree",
  } as never);
  expect(await f.read("independent", "session")).toEqual({
    projectId: "independent",
    sessionId: "session",
    source: "task",
    path: "task/worktree",
  });
  f.conversations.scheduledWorkspace.mockResolvedValue({
    path: "task/worktree",
    released: true,
  } as never);
  expect(await f.read("independent", "session")).toEqual({
    projectId: "independent",
    sessionId: "session",
    source: "task",
  });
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
