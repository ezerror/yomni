import type { PluginContext, PluginModule } from "./plugins";

/** Workspace/content locations supplied only to declared domain consumers. */
export interface WorkspacePluginCapabilities {
  readonly userDataPath?: string;
}

export interface WorkspacePluginContext
  extends PluginContext,
    WorkspacePluginCapabilities {}
export type WorkspacePluginModule = PluginModule<WorkspacePluginContext>;
