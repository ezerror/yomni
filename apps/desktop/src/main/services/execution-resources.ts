import { ResourceLifetime } from "@anypal/plugin-host";
import type { ToolContext } from "@anypal/contracts";

export interface ExecutionWorkspaces {
  list(): readonly { id: string; path: string }[];
  signal(context: Partial<ToolContext>): AbortSignal;
  refresh(): Promise<void>;
  close(): Promise<void>;
}

/** Business-owned cancellation. It never starts or stops a plugin instance. */
export class ExecutionResources implements ExecutionWorkspaces {
  private readonly lifetime = new ResourceLifetime();
  private readonly resources = new Map<
    string,
    {
      context: Partial<ToolContext>;
      lifetime: ResourceLifetime;
    }
  >();

  constructor(
    readonly list: ExecutionWorkspaces["list"],
    private readonly workspace?: (
      projectId: string,
      sessionId: string,
    ) => Promise<string | undefined>,
  ) {}

  signal(context: Partial<ToolContext>): AbortSignal {
    if (!context.projectId && !context.sessionId && !context.workspacePath)
      return this.lifetime.signal;
    const key = JSON.stringify([
      context.projectId,
      context.sessionId,
      context.workspacePath,
    ]);
    let resource = this.resources.get(key);
    if (!resource) {
      resource = {
        context: {
          ...(context.projectId ? { projectId: context.projectId } : {}),
          ...(context.sessionId ? { sessionId: context.sessionId } : {}),
          ...(context.workspacePath
            ? { workspacePath: context.workspacePath }
            : {}),
        },
        lifetime: this.lifetime.fork(),
      };
      this.resources.set(key, resource);
    }
    return resource.lifetime.signal;
  }

  async refresh(): Promise<void> {
    const workspaces = this.list();
    for (const [key, resource] of this.resources) {
      const { projectId, sessionId, workspacePath } = resource.context;
      if (!projectId) continue;
      const root = workspaces.find((item) => item.id === projectId);
      const path =
        root && sessionId && this.workspace
          ? await this.workspace(projectId, sessionId).catch(() => undefined)
          : root?.path;
      if (path && (!workspacePath || path === workspacePath)) continue;
      await resource.lifetime.dispose(new Error("EXECUTION_RESOURCE_REMOVED"));
      if (this.resources.get(key) === resource) this.resources.delete(key);
    }
  }

  async close(): Promise<void> {
    await this.lifetime.dispose();
    this.resources.clear();
  }
}
