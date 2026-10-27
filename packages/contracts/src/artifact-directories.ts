import type { ToolContext } from "./plugins";

export interface PluginArtifactDirectory {
  /** Plugin-owned conversation container. Model file tools cannot write here. */
  readonly path: string;
  /** The sole additional read/write root granted to file tools in this conversation. */
  readonly writablePath: string;
}

export interface PluginArtifactDirectoriesApi {
  directory(context: ToolContext): Promise<PluginArtifactDirectory>;
}
