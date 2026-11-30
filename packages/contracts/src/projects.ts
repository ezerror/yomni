/** Stable presentation keys; renderers fall back for keys they do not recognize. */
export interface ProjectAppearance {
  readonly icon: string;
  readonly color: string;
}
export interface ProjectDetailsPatch {
  readonly name?: string;
  readonly appearance?: ProjectAppearance;
  /** Rebind a local project to an existing directory without moving files. */
  readonly path?: string;
}
export interface Project {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  /** Directory identity owned by the workspace-resource provider. */
  readonly resourceId: import("./workspace-resources").WorkspaceResourceId;
  readonly source: "local" | "ssh";
  readonly appearance?: ProjectAppearance;
}
export interface ProjectSnapshot {
  /** Empty when the catalog has no projects. */
  readonly activeId: string;
  readonly items: readonly Project[];
}

/** Public contracts implemented by the built-in project catalog plugin. */
export const PROJECT_CATALOG_CONTRACT = {
  contract: "yomni.projects.catalog",
  apiVersion: 1,
} as const;
export const PROJECT_OPERATIONS_CONTRACT = {
  contract: "yomni.projects.operations",
  apiVersion: 1,
} as const;
export interface ProjectCatalogEvent {
  readonly revision: number;
  readonly snapshot: ProjectSnapshot;
}

export interface ConversationWorkspace {
  readonly projectId?: string | undefined;
  readonly sessionId?: string;
  readonly path?: string;
  readonly resourceId?: string;
  readonly source: "project" | "session" | "task" | "resource";
}
