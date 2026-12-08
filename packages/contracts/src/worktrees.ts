export const WORKTREES_OWNER = "yomni.worktrees";
export const WORKTREE_RESOURCES_CONTRACT = {
  contract: "yomni.worktrees.resources",
  apiVersion: 1,
} as const;

export const WORKTREE_CATALOG_CONTRACT = {
  contract: "yomni.worktrees.catalog",
  apiVersion: 1,
} as const;

export interface WorktreeIdentity {
  readonly name: string;
  readonly primary: boolean;
  readonly branch?: string;
  readonly commit?: string;
}

export interface ProjectWorktreeIdentities {
  readonly project?: WorktreeIdentity;
  readonly bindings: readonly { readonly path: string; readonly worktree: WorktreeIdentity }[];
}

export interface WorktreeAllocateInput {
  readonly repositoryResource: string;
  /** Opaque idempotency key in the actual caller's namespace. */
  readonly key: string;
  readonly checkout: "branch" | "detached";
  readonly baseCommit?: string;
  readonly baseBranch?: string;
  readonly includeLocalChanges?: boolean;
}
export interface WorktreeResource {
  readonly id: string;
  readonly repositoryResource: string;
  readonly resourceId: string;
  readonly key: string;
  readonly kind: "git-worktree";
  readonly path: string;
  readonly baseCommit: string;
  readonly baseBranch?: string;
  readonly checkout: "branch" | "detached";
  readonly branch?: string;
  readonly released?: true;
}
export interface WorktreeStatus {
  readonly head: string;
  readonly branch?: string;
  readonly changes: string;
  readonly dirty: boolean;
}
export interface WorktreeOperations {
  available(repositoryResource: string): Promise<boolean>;
  allocate(input: WorktreeAllocateInput): Promise<WorktreeResource>;
  get(id: string): Promise<WorktreeResource | null>;
  inspect(id: string): Promise<WorktreeStatus>;
  createBranch(id: string, name: string): Promise<WorktreeResource>;
  archive(id: string): Promise<{ readonly branch?: string }>;
}
