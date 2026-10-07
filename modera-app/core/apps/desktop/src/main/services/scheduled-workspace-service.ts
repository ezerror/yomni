import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { ScheduledTaskSource, ScheduledTaskWorkspace } from "@modera/contracts";
import type { ConversationService } from "./conversation-service";

export interface ScheduledWorkspaceRequest {
  readonly projectId: string;
  readonly owner: string;
  readonly taskId: string;
  readonly workbenchId: string;
}

/** Host port only. A Git backend owns provisioning, revision choice, retention and cleanup. */
export interface ScheduledWorkspaceAllocator {
  available(projectId: string): boolean | Promise<boolean>;
  allocate(request: ScheduledWorkspaceRequest): Promise<ScheduledTaskWorkspace>;
  /** Release only a checked, idle task workspace; preserve its Git branch and commits. */
  release?(request: ScheduledWorkspaceRequest, workspace: ScheduledTaskWorkspace): Promise<{ branch: string }>;
}

/** Reuses task identity across fresh implementation/review/rework conversations. */
export class ScheduledWorkspaceService {
  private readonly pending = new Map<string, { workbenchId: string; promise: Promise<ScheduledTaskWorkspace> }>();
  private readonly allocated = new Map<string, { workbenchId: string; workspace: ScheduledTaskWorkspace }>();

  constructor(
    private readonly conversations: Pick<ConversationService, "list" | "get">,
    private readonly backend: () => ScheduledWorkspaceAllocator | undefined,
  ) {}

  async available(projectId: string): Promise<boolean> {
    return projectId !== "independent" && (await this.backend()?.available(projectId) ?? false);
  }

  async resolve(projectId: string, source: ScheduledTaskSource): Promise<ScheduledTaskWorkspace> {
    if (projectId === "independent" || !source.owner || !source.taskId || !source.workbenchId)
      throw new Error("Task worktree requires a project and host-bound task ownership");
    const request: ScheduledWorkspaceRequest = { projectId, owner: source.owner, taskId: source.taskId, workbenchId: source.workbenchId };
    const key = JSON.stringify([projectId, request.owner, request.taskId]);
    const saved = await Promise.all((await this.conversations.list(projectId)).map(item => this.conversations.get(item.id)));
    const prior = saved.filter(item => item?.scheduledSource?.owner === request.owner && item.scheduledSource.taskId === request.taskId);
    if (prior.some(item => item!.scheduledSource!.workbenchId !== request.workbenchId)) throw new Error("Task workspace belongs to another workbench");
    if (prior.some(item => item!.scheduledSource!.workspace?.released)) throw new Error("Task workspace was released and cannot be reused");
    const existing = this.pending.get(key) ?? this.allocated.get(key);
    if (existing && existing.workbenchId !== request.workbenchId) throw new Error("Task workspace belongs to another workbench");
    const operation = this.pending.get(key)?.promise ?? this.allocate(key, request);
    this.pending.set(key, { workbenchId: request.workbenchId, promise: operation });
    try {
      return structuredClone(await operation);
    } finally {
      if (this.pending.get(key)?.promise === operation) this.pending.delete(key);
    }
  }

  private async validate(workspace: ScheduledTaskWorkspace): Promise<ScheduledTaskWorkspace> {
    if (workspace?.kind !== "git-worktree" || typeof workspace.path !== "string" || !isAbsolute(workspace.path))
      throw new Error("Invalid host-allocated task worktree");
    const path = await realpath(workspace.path);
    if (!(await stat(path)).isDirectory()) throw new Error("Task worktree is not a directory");
    return { kind: "git-worktree", path };
  }

  private async allocate(key: string, request: ScheduledWorkspaceRequest): Promise<ScheduledTaskWorkspace> {
    const saved = await Promise.all((await this.conversations.list(request.projectId)).map(item => this.conversations.get(item.id)));
    const previous = saved.find(item => item?.scheduledSource?.owner === request.owner && item.scheduledSource.taskId === request.taskId && item.scheduledSource.workspace);
    if (previous?.scheduledSource && previous.scheduledSource.workbenchId !== request.workbenchId)
      throw new Error("Task workspace belongs to another workbench");
    let workspace = previous?.scheduledSource?.workspace ?? this.allocated.get(key)?.workspace;
    if (!workspace) {
      const backend = this.backend();
      if (!backend || !await backend.available(request.projectId)) throw new Error("Isolated task workspaces unavailable");
      workspace = await backend.allocate(request);
    }
    workspace = await this.validate(workspace);
    const reused = saved.some(item => item?.scheduledSource?.workspace?.path === workspace.path &&
      (item.scheduledSource.owner !== request.owner || item.scheduledSource.taskId !== request.taskId));
    if (reused || [...this.allocated].some(([otherKey, other]) => otherKey !== key && other.workspace.path === workspace.path))
      throw new Error("Task worktree is already owned by another task");
    this.allocated.set(key, { workbenchId: request.workbenchId, workspace });
    return workspace;
  }
}
