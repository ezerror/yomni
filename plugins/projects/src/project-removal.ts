import type { ProjectService } from "./project-service";

export interface ProjectPluginCleanup {
  forgetProject(projectId: string): Promise<void>;
}

/** Coordinates durable catalog removal and cleanup of plugin-owned project data. */
export class ProjectRemovalService {
  private readonly replaying = new Map<string, Promise<void>>();
  constructor(
    private readonly projects: Pick<
      ProjectService,
      | "get"
      | "removeForPluginCleanup"
      | "pendingPluginCleanupIds"
      | "markPluginCleanupDone"
    >,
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

  private replayOne(id: string): Promise<void> {
    const current = this.replaying.get(id);
    if (current) return current;
    const operation = Promise.resolve()
      .then(async () => {
        try {
          await this.plugins.forgetProject(id);
          await this.projects.markPluginCleanupDone(id);
        } catch (error) {
          // The project record is already gone. Keep the durable pending ID for retry.
          console.warn(`[Project cleanup pending: ${id}]`, error);
        }
      })
      .finally(() => {
        this.replaying.delete(id);
      });
    this.replaying.set(id, operation);
    return operation;
  }
}
