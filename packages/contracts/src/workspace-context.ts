import type { PluginContext, PluginModule } from "./plugins";

/** Workspace/content locations supplied only to declared domain consumers. */
export interface WorkspacePluginCapabilities {
  readonly userDataPath?: string;
  readonly artifactDirectories?: import("./artifact-directories").PluginArtifactDirectoriesApi;
}

export interface WorkspacePluginContext
  extends PluginContext,
    WorkspacePluginCapabilities {}
export type WorkspacePluginModule = PluginModule<WorkspacePluginContext>;
