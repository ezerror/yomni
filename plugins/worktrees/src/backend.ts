import type { WorktreeStatus } from "@anypal/contracts/worktrees";

/** Private Git algorithm inputs. Public callers never supply a path or an owner. */
export interface GitWorkspace {
  readonly kind: "git-worktree";
  readonly path: string;
  readonly baseCommit?: string | undefined;
  readonly baseBranch?: string | undefined;
  readonly checkout?: "branch" | "detached" | undefined;
  readonly branch?: string | undefined;
  readonly released?: true | undefined;
}
export interface GitWorkspaceRequest {
  readonly repositoryResource: string;
  readonly owner: string;
  readonly key: string;
  readonly baseCommit?: string;
  readonly baseBranch?: string;
  readonly checkout: "branch" | "detached";
  readonly includeLocalChanges?: boolean;
}
export interface GitWorkspaceBackend {
  available(repositoryResource: string): Promise<boolean>;
  prepare(
    request: GitWorkspaceRequest,
  ): Promise<GitWorkspace & { readonly baseCommit: string }>;
  allocate(request: GitWorkspaceRequest): Promise<GitWorkspace>;
  inspect(
    request: GitWorkspaceRequest,
    workspace: GitWorkspace,
  ): Promise<WorktreeStatus>;
  isReleased(
    request: GitWorkspaceRequest,
    workspace: GitWorkspace,
  ): Promise<boolean>;
  createBranch(
    request: GitWorkspaceRequest,
    workspace: GitWorkspace,
    name: string,
  ): Promise<GitWorkspace>;
  release(
    request: GitWorkspaceRequest,
    workspace: GitWorkspace,
  ): Promise<{ branch?: string }>;
}
