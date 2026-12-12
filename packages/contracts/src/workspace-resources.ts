/** Opaque directory identity. Its spelling carries no project, conversation or task meaning. */
export type WorkspaceResourceId = string;

export interface WorkspaceResource {
  readonly id: WorkspaceResourceId;
  readonly path: string;
  readonly managed: boolean;
  readonly label?: string;
  readonly createdAt: string;
}

export interface WorkspaceResourceUsage {
  readonly busy: boolean;
  readonly leases: number;
}

export interface WorkspaceResourceSnapshot {
  readonly revision: number;
  readonly resources: readonly (WorkspaceResource & {
    readonly leases: number;
  })[];
}

/** A reference-transport capability pinned to both the caller activation and provider generation. */
export interface WorkspaceLease {
  readonly resource: WorkspaceResourceId;
  readonly path: string;
  readonly owner: string;
  readonly generation: symbol;
  readonly signal: AbortSignal;
  assertActive(): void;
  release(): void;
}

/** Exclusive directory-removal fence. Cancellation preserves the resource identity. */
export interface WorkspaceRemovalReservation {
  readonly resource: WorkspaceResourceId;
  readonly owner: string;
  readonly generation: symbol;
  readonly signal: AbortSignal;
  assertActive(): void;
  /** Commit unregistration after the directory owner completes its operation. Never deletes files. */
  finish(): Promise<void>;
  cancel(): void;
}

export interface WorkspaceRegisterInput {
  readonly path: string;
  readonly label?: string;
}
export interface WorkspaceAllocateInput {
  readonly label?: string;
}
export interface WorkspaceCreateInput {
  readonly parent: string;
  readonly name: string;
  readonly label?: string;
}

export const WORKSPACE_RESOURCES_CONTRACT = {
  contract: "yomni.workspaces.resources",
  apiVersion: 1,
} as const;
export const CONVERSATION_FOLDERS_CONTRACT = {
  contract: "yomni.workspaces.conversation-folders", apiVersion: 1,
} as const;
export const CONVERSATION_FOLDERS_READ = "yomni.workspace-resources.read-folders";
export const CONVERSATION_FOLDERS_MANAGE = "yomni.workspace-resources.manage-folders";
export interface ConversationFolder {
  readonly resourceId: WorkspaceResourceId;
  readonly name: string;
  /** A missing directory stays removable but conveys no filesystem authority. */
  readonly path?: string;
}
export const WORKSPACE_LEASES_CONTRACT = {
  contract: "yomni.workspaces.leases",
  apiVersion: 1,
  transport: "reference",
} as const;
export const WORKSPACE_REMOVALS_CONTRACT = {
  contract: "yomni.workspaces.removals",
  apiVersion: 1,
  transport: "reference",
} as const;
