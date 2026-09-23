import type { PluginManifest } from "./plugins";
export type RevisionCommand =
  | { action: "prepare"; sources: RevisionFiles; parent?: string }
  | { action: "list"; pluginId: string }
  | {
      action: "read" | "preview" | "install" | "replace" | "enable" | "disable";
      revisionId: string;
    };
export interface PluginRevisionsApi {
  execute(
    command: RevisionCommand,
    context: import("./plugins").ToolContext,
  ): Promise<unknown>;
}

/** Text sources and bundled artifacts only; dependencies are built outside this store. */
export type RevisionFiles = Readonly<Record<string, string>>;
export interface RevisionPreview {
  id: string;
  revisionId: string;
  artifactDigest: string;
  createdAt: string;
  status: "running" | "passed" | "failed";
  detail?: string;
  output?: string;
}
export interface PluginRevision {
  schemaVersion: 1;
  id: string;
  pluginId: string;
  parent?: string;
  createdAt: string;
  sourceDigest: string;
  artifactDigest?: string;
  manifest?: PluginManifest;
  status: "prepared" | "validated" | "failed";
  checks: { name: string; passed: boolean; detail?: string }[];
}
