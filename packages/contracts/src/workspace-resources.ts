/** A host-validated directory that a conversation may use as its workspace. */
export const WORKSPACE_RESOURCE_CONTRACT = {
  contract: "pal.workspaces.resources",
  apiVersion: 1,
} as const;

export interface WorkspaceResource {
  readonly id: string;
  readonly projectId: string;
  readonly kind: "git-worktree";
  readonly label: string;
  readonly path: string;
  readonly owner: string;
  readonly status: "ready" | "missing" | "removing";
  readonly removing?: boolean;
  readonly sessions: readonly string[];
  readonly busy: boolean;
}
