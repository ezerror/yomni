import type { ProjectService } from "../projects/project-service";
import { HostError } from "../infrastructure/host-error";

export interface ProjectSessionLookup {
  hasPersistedSessions(projectId: string): Promise<boolean>;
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
    await this.projects.remove(id);
    await this.plugins.forgetProject(id);
  }
}
