/** Conversation workspace binding and occupancy, independent of resource type. */
export const WORKSPACE_BINDING_CONTRACT = {
  contract: "yomni.conversations.workspaces",
  apiVersion: 1,
} as const;

export interface ConversationWorkspaceBinding {
  readonly resourceId: string;
  readonly path: string;
}

export interface WorkspaceUse {
  readonly path: string;
  readonly sessions: readonly string[];
  readonly busy: boolean;
}

export interface WorkspaceBindingSnapshot {
  readonly current?: ConversationWorkspaceBinding;
  readonly usage: readonly WorkspaceUse[];
}
