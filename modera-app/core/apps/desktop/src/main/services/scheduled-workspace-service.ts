import { realpath, stat } from "@modera/plugin-sdk/workspace-fs";
import { isAbsolute } from "@modera/plugin-sdk/workspace-path";
import type {
  ScheduledTaskSource,
  ScheduledTaskWorkspace,
  PluginSchedulingApi,
} from "@modera/contracts";
import type { ConversationService } from "./conversation-service";

export interface ScheduledWorkspaceRequest {
  readonly projectId: string;
  readonly owner: string;
  readonly taskId: string;
  readonly workbenchId: string;
  readonly baseCommit?: string;
  readonly baseBranch?: string;
  readonly checkout?: "branch" | "detached";
  readonly includeLocalChanges?: boolean;
}

/** Host port only. A Git backend owns provisioning, revision choice, retention and cleanup. */
export interface ScheduledWorkspaceAllocator {
  available(projectId: string): boolean | Promise<boolean>;
  allocate(request: ScheduledWorkspaceRequest): Promise<ScheduledTaskWorkspace>;
  /** Release only a checked, idle task workspace; preserve its Git branch and commits. */
  inspect?(
    request: ScheduledWorkspaceRequest,
    workspace: ScheduledTaskWorkspace,
  ): ReturnType<NonNullable<PluginSchedulingApi["workspaceStatus"]>>;
  createBranch?(
    request: ScheduledWorkspaceRequest,
    workspace: ScheduledTaskWorkspace,
    name: string,
  ): Promise<ScheduledTaskWorkspace>;
  release?(
    request: ScheduledWorkspaceRequest,
    workspace: ScheduledTaskWorkspace,
  ): Promise<{ branch?: string }>;
}

/** Reuses task identity across fresh implementation/review/rework conversations. */
export class ScheduledWorkspaceService {
  private readonly pending = new Map<
    string,
    {
      workbenchId: string;
      baseCommit: string | undefined;
      promise: Promise<ScheduledTaskWorkspace>;
    }
  >();
  private readonly allocated = new Map<
    string,
    {
      workbenchId: string;
      baseCommit: string | undefined;
      workspace: ScheduledTaskWorkspace;
    }
  >();
  private readonly archiving = new Set<string>();

  constructor(
    private readonly conversations: Pick<ConversationService, "list" | "get"> &
      Partial<Pick<ConversationService, "setScheduledSource">>,
    private readonly backend: () => ScheduledWorkspaceAllocator | undefined,
    private readonly isBusy?: (sessionId: string) => boolean,
  ) {}

  async available(projectId: string): Promise<boolean> {
    return (
      projectId !== "independent" &&
      ((await this.backend()?.available(projectId)) ?? false)
    );
  }

  async resolve(
    projectId: string,
    source: ScheduledTaskSource,
  ): Promise<ScheduledTaskWorkspace> {
    if (
      projectId === "independent" ||
      !source.owner ||
      !source.taskId ||
      !source.workbenchId
    )
      throw new Error(
        "Task worktree requires a project and host-bound task ownership",
      );
    const request: ScheduledWorkspaceRequest = {
      projectId,
      owner: source.owner,
      taskId: source.taskId,
      workbenchId: source.workbenchId,
      ...(source.baseCommit ? { baseCommit: source.baseCommit } : {}),
      ...(source.baseBranch ? { baseBranch: source.baseBranch } : {}),
      ...(source.checkout ? { checkout: source.checkout } : {}),
      ...(source.includeLocalChanges !== undefined
        ? { includeLocalChanges: source.includeLocalChanges }
        : {}),
    };
    const key = JSON.stringify([projectId, request.owner, request.taskId]);
    if (this.archiving.has(key))
      throw new Error("Task workspace archive is in progress");
    const saved = await Promise.all(
      (await this.conversations.list(projectId)).map((item) =>
        this.conversations.get(item.id),
      ),
    );
    const prior = saved.filter(
      (item) =>
        item?.scheduledSource?.owner === request.owner &&
        item.scheduledSource.taskId === request.taskId,
    );
    if (
      prior.some(
        (item) => item!.scheduledSource!.workbenchId !== request.workbenchId,
      )
    )
      throw new Error("Task workspace belongs to another workbench");
    if (
      prior.some(
        (item) => item!.scheduledSource!.baseCommit !== request.baseCommit,
      )
    )
      throw new Error("Task workspace belongs to another base revision");
    if (prior.some((item) => item!.scheduledSource!.workspace?.released))
      throw new Error("Task workspace was released and cannot be reused");
    const existing = this.pending.get(key) ?? this.allocated.get(key);
    if (existing && existing.workbenchId !== request.workbenchId)
      throw new Error("Task workspace belongs to another workbench");
    if (existing && existing.baseCommit !== request.baseCommit)
      throw new Error("Task workspace belongs to another base revision");
    const operation =
      this.pending.get(key)?.promise ?? this.allocate(key, request);
    this.pending.set(key, {
      workbenchId: request.workbenchId,
      baseCommit: request.baseCommit,
      promise: operation,
    });
    try {
      return structuredClone(await operation);
    } finally {
      if (this.pending.get(key)?.promise === operation)
        this.pending.delete(key);
    }
  }

  /** Host-owned transaction. A failed Git release restores the marker while the path still exists. */
  async archive(
    projectId: string,
    source: ScheduledWorkspaceRequest,
  ): Promise<{ branch?: string }> {
    if (
      projectId === "independent" ||
      source.projectId !== projectId ||
      !source.owner ||
      !source.taskId ||
      !source.workbenchId
    )
      throw new Error("Task worktree requires host-bound ownership");
    const key = JSON.stringify([projectId, source.owner, source.taskId]);
    if (this.archiving.has(key) || this.pending.has(key))
      throw new Error("Task workspace is already changing");
    const backend = this.backend();
    if (!backend?.release || !this.conversations.setScheduledSource)
      throw new Error("Task workspace archive is unavailable");
    this.archiving.add(key);
    try {
      const saved = await Promise.all(
        (await this.conversations.list(projectId)).map((item) =>
          this.conversations.get(item.id),
        ),
      );
      const owned = saved.filter(
        (item) =>
          item?.scheduledSource?.owner === source.owner &&
          item.scheduledSource.taskId === source.taskId,
      );
      if (
        !owned.length ||
        owned.some(
          (item) =>
            item!.scheduledSource!.workbenchId !== source.workbenchId ||
            item!.scheduledSource!.projectId !== projectId,
        )
      )
        throw new Error(
          "Task workspace belongs to another workbench or project",
        );
      const workspace = owned[0]!.scheduledSource?.workspace;
      if (
        !workspace ||
        workspace.released ||
        owned.some(
          (item) =>
            item!.scheduledSource!.workspace?.path !== workspace.path ||
            item!.scheduledSource!.workspace?.released,
        )
      )
        throw new Error("Task workspace is unavailable or already released");
      if (
        owned.some(
          (item) =>
            (item!.run &&
              !["completed", "cancelled", "failed", "interrupted"].includes(
                item!.run!.status,
              )) ||
            this.isBusy?.(item!.id),
        )
      )
        throw new Error(
          "Stop and verify every task run before archiving its workspace",
        );
      const marked: typeof owned = [];
      try {
        for (const item of owned) {
          await this.conversations.setScheduledSource(
            item!.id,
            {
              ...item!.scheduledSource!,
              workspace: { ...workspace, released: true },
            },
            () => this.isBusy?.(item!.id) ?? false,
          );
          marked.push(item);
        }
        const result = await backend.release(source, workspace);
        for (const item of marked) {
          const { branch: _previous, ...retained } = workspace;
          await this.conversations.setScheduledSource(
            item!.id,
            {
              ...item!.scheduledSource!,
              workspace: {
                ...retained,
                ...(result.branch
                  ? { branch: result.branch, checkout: "branch" as const }
                  : {}),
                released: true,
              },
            },
            () => false,
          );
        }
        this.allocated.delete(key);
        return result;
      } catch (error) {
        if (
          await stat(workspace.path).then(
            () => true,
            () => false,
          )
        ) {
          for (const item of marked.reverse())
            await this.conversations.setScheduledSource(
              item!.id,
              item!.scheduledSource!,
              () => false,
            );
        }
        throw error;
      }
    } finally {
      this.archiving.delete(key);
    }
  }

  async manage(
    projectId: string,
    source: ScheduledWorkspaceRequest,
    workspace: ScheduledTaskWorkspace,
    name?: string,
  ) {
    const backend = this.backend();
    if (!backend?.inspect)
      throw new Error("Task workspace inspection unavailable");
    if (name === undefined) return backend.inspect(source, workspace);
    if (!backend.createBranch || !this.conversations.setScheduledSource)
      throw new Error("Task workspace branch creation unavailable");
    const key = JSON.stringify([projectId, source.owner, source.taskId]);
    if (this.archiving.has(key) || this.pending.has(key))
      throw new Error("Task workspace is already changing");
    this.archiving.add(key);
    const marked: NonNullable<
      Awaited<ReturnType<ConversationService["get"]>>
    >[] = [];
    try {
      const saved = await Promise.all(
        (await this.conversations.list(projectId)).map((item) =>
          this.conversations.get(item.id),
        ),
      );
      const owned = saved.filter(
        (item) =>
          item?.scheduledSource?.owner === source.owner &&
          item.scheduledSource.taskId === source.taskId,
      );
      if (
        !owned.length ||
        owned.some(
          (item) =>
            item!.scheduledSource!.workspace?.path !== workspace.path ||
            item!.scheduledSource!.workspace?.released ||
            item!.scheduledSource!.workbenchId !== source.workbenchId,
        )
      )
        throw new Error("Task workspace ownership changed");
      for (const item of owned) {
        if (
          this.isBusy?.(item!.id) ||
          (item!.run &&
            !["completed", "cancelled", "failed", "interrupted"].includes(
              item!.run.status,
            ))
        )
          throw new Error("Stop the current run before creating a branch");
        await this.conversations.setScheduledSource(
          item!.id,
          {
            ...item!.scheduledSource!,
            workspace: { ...workspace, released: true },
          },
          () => this.isBusy?.(item!.id) ?? false,
        );
        marked.push(item!);
      }
      const updated = await backend.createBranch(source, workspace, name);
      for (const item of marked)
        await this.conversations.setScheduledSource(
          item.id,
          { ...item.scheduledSource!, workspace: updated },
          () => false,
        );
      this.allocated.delete(key);
      return updated;
    } catch (error) {
      for (const item of marked)
        await this.conversations.setScheduledSource(
          item.id,
          item.scheduledSource!,
          () => false,
        );
      throw error;
    } finally {
      this.archiving.delete(key);
    }
  }

  private async validate(
    workspace: ScheduledTaskWorkspace,
  ): Promise<ScheduledTaskWorkspace> {
    if (
      workspace?.kind !== "git-worktree" ||
      typeof workspace.path !== "string" ||
      !isAbsolute(workspace.path)
    )
      throw new Error("Invalid host-allocated task worktree");
    const path = await realpath(workspace.path);
    if (!(await stat(path)).isDirectory())
      throw new Error("Task worktree is not a directory");
    if (
      workspace.branch !== undefined &&
      (typeof workspace.branch !== "string" ||
        !workspace.branch ||
        workspace.branch.length > 200 ||
        /[\x00-\x1f\x7f]/.test(workspace.branch))
    )
      throw new Error("Invalid host-allocated task branch");
    return { ...workspace, kind: "git-worktree", path };
  }

  private async allocate(
    key: string,
    request: ScheduledWorkspaceRequest,
  ): Promise<ScheduledTaskWorkspace> {
    const saved = await Promise.all(
      (await this.conversations.list(request.projectId)).map((item) =>
        this.conversations.get(item.id),
      ),
    );
    const previous = saved.find(
      (item) =>
        item?.scheduledSource?.owner === request.owner &&
        item.scheduledSource.taskId === request.taskId &&
        item.scheduledSource.workspace,
    );
    if (
      previous?.scheduledSource &&
      previous.scheduledSource.workbenchId !== request.workbenchId
    )
      throw new Error("Task workspace belongs to another workbench");
    let workspace =
      previous?.scheduledSource?.workspace ??
      this.allocated.get(key)?.workspace;
    if (!workspace) {
      const backend = this.backend();
      if (!backend || !(await backend.available(request.projectId)))
        throw new Error("Isolated task workspaces unavailable");
      workspace = await backend.allocate(request);
    }
    workspace = await this.validate(workspace);
    const reused = saved.some(
      (item) =>
        item?.scheduledSource?.workspace?.path === workspace.path &&
        (item.scheduledSource.owner !== request.owner ||
          item.scheduledSource.taskId !== request.taskId),
    );
    if (
      reused ||
      [...this.allocated].some(
        ([otherKey, other]) =>
          otherKey !== key && other.workspace.path === workspace.path,
      )
    )
      throw new Error("Task worktree is already owned by another task");
    this.allocated.set(key, {
      workbenchId: request.workbenchId,
      baseCommit: request.baseCommit,
      workspace,
    });
    return workspace;
  }
}
