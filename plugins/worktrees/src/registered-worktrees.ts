import type { WorkspaceResourceClient } from "@yomni/plugin-sdk/workspace-resources";
import { WorktreeManager } from "./worktrees";

/** Git keeps its own worktree metadata; directory identity belongs to the resource registry. */
export class RegisteredWorktrees {
  constructor(
    private readonly manager: WorktreeManager,
    private readonly resources: Pick<WorkspaceResourceClient, "register">,
  ) {}

  async list(workspace: string, signal?: AbortSignal, projectId?: string) {
    const listed = await this.manager.list(workspace, signal, projectId);
    const entries = await Promise.all(
      listed.entries.map(async (entry) => {
        const resource = await this.resources.register(
          { path: entry.path, label: entry.name },
          signal ? { signal } : undefined,
        );
        return { ...entry, resourceId: resource.id, path: resource.path };
      }),
    );
    return { ...listed, entries };
  }

  async create(
    workspace: string,
    input: unknown,
    signal?: AbortSignal,
    report?: (update: { label: string; detail?: string }) => Promise<void>,
    selectRoot?: () => Promise<string | undefined>,
  ) {
    const created = await this.manager.create(
      workspace,
      input,
      signal,
      report,
      selectRoot,
    );
    // Registration failure preserves the actual Git worktree; a later scan retries it.
    const resource = await this.resources.register(
      { path: created.path, label: created.name },
      signal ? { signal } : undefined,
    );
    return { ...created, resourceId: resource.id, path: resource.path };
  }
}
