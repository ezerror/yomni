import type { ProjectService } from "../projects/project-service";
import { HostError } from "../infrastructure/host-error";

export interface ProjectSessionLookup {
  hasPersistedSessions(projectId: string): Promise<boolean>;
  discardDrafts(projectId: string): void;
}

export interface ProjectPluginCleanup {
  forgetProject(projectId: string): Promise<void>;
}

/** Coordinates project removal without exposing session and plugin policy to IPC. */
export class ProjectRemovalService {
  constructor(
    private readonly projects: ProjectService,
    private readonly sessions: ProjectSessionLookup,
    private readonly plugins: ProjectPluginCleanup,
  ) {}

  async remove(id: string): Promise<void> {
    this.projects.get(id);
    if (await this.sessions.hasPersistedSessions(id))
      throw new HostError(
        "INVALID_STATE",
        "project-lifecycle",
        "请先删除该项目的会话（包括归档会话），再移除项目。磁盘文件不会删除。",
        false,
      );
    await this.projects.removeForPluginCleanup(id);
    this.sessions.discardDrafts(id);
    await this.replayOne(id);
  }

  /** Safe to call after every startup; cleanup is idempotent and the pending IDs are durable. */
  async replayPending(): Promise<void> {
    for (const id of this.projects.pendingPluginCleanupIds())
      await this.replayOne(id);
  }

  private async replayOne(id: string): Promise<void> {
    try {
      await this.plugins.forgetProject(id);
      await this.projects.markPluginCleanupDone(id);
    } catch (error) {
      // The project record is already gone. Keep the durable pending ID for retry.
      console.warn(`[Project cleanup pending: ${id}]`, error);
    }
  }
}
