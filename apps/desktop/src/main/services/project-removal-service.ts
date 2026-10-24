import type { ProjectService } from "../projects/project-service";

export interface ProjectPluginCleanup {
  forgetProject(projectId: string): Promise<void>;
}

/** Coordinates durable catalog removal and generic plugin lifecycle cleanup. */
export class ProjectRemovalService {
  constructor(
    private readonly projects: ProjectService,
    private readonly plugins: ProjectPluginCleanup,
  ) {}

  async remove(id: string): Promise<void> {
    this.projects.get(id);
    // Removing the catalog entry must not delete or depend on persisted sessions.
    await this.projects.removeForPluginCleanup(id);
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
