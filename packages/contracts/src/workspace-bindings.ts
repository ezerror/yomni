/** Conversation workspace binding and occupancy, independent of resource type. */
export const WORKSPACE_BINDING_CONTRACT = {
  contract: "pal.conversations.workspaces",
  apiVersion: 1,
} as const;

export interface WorkspaceUse {
  readonly path: string;
  readonly sessions: readonly string[];
  readonly busy: boolean;
}

export interface WorkspaceBindingSnapshot {
  readonly current?: { readonly resourceId: string; readonly path: string };
  readonly usage: readonly WorkspaceUse[];
}
