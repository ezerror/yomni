import { expect, test, vi } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Conversation, SessionId } from "@modera/contracts";
import { ConversationService } from "../apps/desktop/src/main/services/conversation-service";
import { ScheduledWorkspaceService } from "../apps/desktop/src/main/services/scheduled-workspace-service";

test("task workspace allocation is deduplicated, persisted, reused after restart and bound to owner/task/workbench", async () => {
  const directory = await mkdtemp(join(tmpdir(), "modera-task-workspace-"));
  try {
    const values = new Map<SessionId, Conversation>();
    const conversations = new ConversationService({
      list: async () => [...values.values()],
      get: async (id) => values.get(id) ?? null,
      save: async (value) => {
        values.set(value.id, structuredClone(value));
      },
    });
    const allocate = vi.fn(async () => {
      const path = join(directory, "task");
      await mkdir(path);
      return { kind: "git-worktree" as const, path, branch: "modera/task-abc" };
    });
    const workspaces = new ScheduledWorkspaceService(conversations, () => ({
      available: () => true,
      allocate,
    }));
    const source = {
      owner: "plugin",
      taskId: "task",
      workbenchId: "plugin.board",
    };
    const [first, second] = await Promise.all([
      workspaces.resolve("project", source),
      workspaces.resolve("project", source),
    ]);
    expect(first).toEqual(second);
    expect(first.branch).toBe("modera/task-abc");
    expect(allocate).toHaveBeenCalledOnce();
    expect(allocate).toHaveBeenCalledWith({ projectId: "project", ...source });
    const conversation = await conversations.create("project");
    await conversations.setScheduledSource(conversation.id, {
      ...source,
      projectId: "project",
      workspace: first,
    });
    await expect(
      workspaces.resolve("project", { ...source, baseCommit: "a".repeat(40) }),
    ).rejects.toThrow("another base revision");
    expect(
      await conversations.scheduledWorkspace(conversation.id, "project"),
    ).toEqual(first);
    await expect(
      conversations.scheduledWorkspace(conversation.id, "other"),
    ).rejects.toThrow("another project");
    await expect(
      conversations.setScheduledSource(conversation.id, {
        ...source,
        projectId: "project",
        workspace: { ...first, path: directory },
      }),
    ).rejects.toThrow("another scheduled task");
    const restarted = new ScheduledWorkspaceService(
      conversations,
      () => undefined,
    );
    expect(await restarted.available("project")).toBe(false);
    expect(await restarted.resolve("project", source)).toEqual(first);
    await expect(
      restarted.resolve("project", { ...source, workbenchId: "plugin.other" }),
    ).rejects.toThrow("another workbench");
    await expect(
      restarted.resolve("project", { ...source, owner: "other" }),
    ).rejects.toThrow("unavailable");
    await expect(
      workspaces.resolve("project", { ...source, workbenchId: "plugin.other" }),
    ).rejects.toThrow("another workbench");
    const released = { ...first, released: true as const };
    await expect(
      conversations.setScheduledSource(
        conversation.id,
        { ...source, projectId: "project", workspace: released },
        () => true,
      ),
    ).rejects.toThrow("Stop the current run");
    await conversations.setScheduledSource(
      conversation.id,
      { ...source, projectId: "project", workspace: released },
      () => false,
    );
    expect(
      await conversations.scheduledWorkspace(conversation.id, "project"),
    ).toEqual(released);
    await expect(workspaces.resolve("project", source)).rejects.toThrow(
      "released",
    );
    await expect(restarted.resolve("project", source)).rejects.toThrow(
      "released",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("unavailable allocators, caller paths and workspaces shared by different tasks are rejected", async () => {
  const directory = await mkdtemp(join(tmpdir(), "modera-task-workspace-"));
  try {
    const conversations = { list: async () => [], get: vi.fn() };
    const source = {
      owner: "plugin",
      taskId: "task",
      workbenchId: "plugin.board",
    };
    const missing = new ScheduledWorkspaceService(
      conversations,
      () => undefined,
    );
    expect(await missing.available("project")).toBe(false);
    await expect(missing.resolve("project", source)).rejects.toThrow(
      "unavailable",
    );
    await expect(missing.resolve("independent", source)).rejects.toThrow(
      "requires a project",
    );
    const invalid = new ScheduledWorkspaceService(conversations, () => ({
      available: () => true,
      allocate: async () => ({
        kind: "git-worktree",
        path: "caller-relative-path",
      }),
    }));
    await expect(invalid.resolve("project", source)).rejects.toThrow(
      "Invalid host-allocated",
    );
    const shared = new ScheduledWorkspaceService(conversations, () => ({
      available: () => true,
      allocate: async () => ({ kind: "git-worktree", path: directory }),
    }));
    await shared.resolve("project", source);
    await expect(
      shared.resolve("project", { ...source, taskId: "other" }),
    ).rejects.toThrow("another task");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("archive marks every task conversation before release and restores markers when release fails", async () => {
  const directory = await mkdtemp(join(tmpdir(), "modera-task-archive-"));
  try {
    const values = new Map<SessionId, Conversation>();
    const conversations = new ConversationService({
      list: async () => [...values.values()],
      get: async (id) => values.get(id) ?? null,
      save: async (value) => {
        values.set(value.id, structuredClone(value));
      },
    });
    const source = {
      projectId: "project",
      owner: "plugin",
      taskId: "task",
      workbenchId: "plugin.board",
    };
    const release = vi.fn(async () => {
      expect(
        (
          await Promise.all(
            (await conversations.list("project")).map((item) =>
              conversations.get(item.id),
            ),
          )
        ).every((item) => item?.scheduledSource?.workspace?.released),
      ).toBe(true);
      throw new Error("dirty worktree");
    });
    const service = new ScheduledWorkspaceService(conversations, () => ({
      available: () => true,
      allocate: async () => ({ kind: "git-worktree", path: directory }),
      release,
    }));
    const workspace = await service.resolve("project", source);
    const first = await conversations.create("project");
    const second = await conversations.create("project");
    for (const item of [first, second])
      await conversations.setScheduledSource(item.id, { ...source, workspace });
    await expect(service.archive("project", source)).rejects.toThrow(
      "dirty worktree",
    );
    expect(release).toHaveBeenCalledOnce();
    for (const item of [first, second])
      expect(
        (await conversations.get(item.id))?.scheduledSource?.workspace
          ?.released,
      ).toBeUndefined();
    expect(await service.resolve("project", source)).toEqual(workspace);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("archive keeps released task history and prevents allocation after restart", async () => {
  const directory = await mkdtemp(
    join(tmpdir(), "modera-task-archive-success-"),
  );
  try {
    const values = new Map<SessionId, Conversation>();
    const conversations = new ConversationService({
      list: async () => [...values.values()],
      get: async (id) => values.get(id) ?? null,
      save: async (value) => {
        values.set(value.id, structuredClone(value));
      },
    });
    const source = {
      projectId: "project",
      owner: "plugin",
      taskId: "task",
      workbenchId: "plugin.board",
    };
    const release = vi.fn(async () => {
      await rm(directory, { recursive: true });
      return { branch: "modera/task-123" };
    });
    const backend = () => ({
      available: () => true,
      allocate: async () => ({
        kind: "git-worktree" as const,
        path: directory,
      }),
      release,
    });
    const service = new ScheduledWorkspaceService(conversations, backend);
    const workspace = await service.resolve("project", source);
    const item = await conversations.create("project");
    await conversations.setScheduledSource(item.id, { ...source, workspace });
    expect(await service.archive("project", source)).toEqual({
      branch: "modera/task-123",
    });
    expect(
      (await conversations.get(item.id))?.scheduledSource?.workspace?.released,
    ).toBe(true);
    await expect(
      new ScheduledWorkspaceService(conversations, backend).resolve(
        "project",
        source,
      ),
    ).rejects.toThrow("released");
    expect(release).toHaveBeenCalledOnce();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("concurrent allocation cannot reuse one task identity with two base commits", async () => {
  const directory = await mkdtemp(join(tmpdir(), "modera-task-base-race-"));
  try {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const allocate = vi.fn(async () => {
      await held;
      return { kind: "git-worktree" as const, path: directory };
    });
    const service = new ScheduledWorkspaceService(
      { list: async () => [], get: async () => null },
      () => ({ available: () => true, allocate }),
    );
    const source = {
      owner: "plugin",
      taskId: "task",
      workbenchId: "plugin.board",
      baseCommit: "a".repeat(40),
    };
    const first = service.resolve("project", source);
    await expect(
      service.resolve("project", { ...source, baseCommit: "b".repeat(40) }),
    ).rejects.toThrow("another base revision");
    release();
    await first;
    expect(allocate).toHaveBeenCalledOnce();
    await expect(
      service.resolve("project", { ...source, baseCommit: "b".repeat(40) }),
    ).rejects.toThrow("another base revision");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("creating a branch blocks execution while updating all task bindings and persists across restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "modera-branch-binding-"));
  try {
    const values = new Map<SessionId, Conversation>();
    const conversations = new ConversationService({
      list: async () => [...values.values()],
      get: async (id) => values.get(id) ?? null,
      save: async (value) => {
        values.set(value.id, structuredClone(value));
      },
    });
    const source = {
      projectId: "project",
      owner: "plugin",
      taskId: "task",
      workbenchId: "plugin.header",
    };
    const workspace = {
      kind: "git-worktree" as const,
      path: directory,
      baseCommit: "a".repeat(40),
      checkout: "detached" as const,
    };
    const first = await conversations.create("project");
    await conversations.setScheduledSource(first.id, { ...source, workspace });
    let busy = true;
    const createBranch = vi.fn(async (_request, input, name) => {
      expect(
        (await conversations.get(first.id))?.scheduledSource?.workspace
          ?.released,
      ).toBe(true);
      return { ...input, checkout: "branch" as const, branch: name };
    });
    const backend = {
      available: () => true,
      allocate: async () => workspace,
      inspect: async () => ({
        head: "a".repeat(40),
        changes: "",
        dirty: false,
      }),
      createBranch,
    };
    const service = new ScheduledWorkspaceService(
      conversations,
      () => backend,
      () => busy,
    );
    await expect(
      service.manage("project", source, workspace, "modera/test"),
    ).rejects.toThrow("Stop");
    expect(createBranch).not.toHaveBeenCalled();
    busy = false;
    await service.manage("project", source, workspace, "modera/test");
    expect(
      (await conversations.get(first.id))?.scheduledSource?.workspace,
    ).toMatchObject({ branch: "modera/test", checkout: "branch" });
    expect(
      (await conversations.get(first.id))?.scheduledSource?.workspace?.released,
    ).toBeUndefined();
    const restarted = new ScheduledWorkspaceService(
      conversations,
      () => backend,
    );
    expect((await restarted.resolve("project", source)).branch).toBe(
      "modera/test",
    );
    await expect(
      service.manage(
        "project",
        { ...source, owner: "forged" },
        workspace,
        "bad",
      ),
    ).rejects.toThrow("ownership");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
