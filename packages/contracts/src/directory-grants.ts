/** Backend-only leases for sharing provider-owned storage with file operations. */
export const DIRECTORY_GRANTS_CONTRACT = {
  contract: "yomni.platform.directory-grants",
  apiVersion: 1,
  transport: "reference",
} as const;
export interface DirectoryGrantScope {
  readonly projectId?: string;
  readonly sessionId?: string;
}
export interface DirectoryGrantRequest {
  readonly path: string;
  readonly scope: DirectoryGrantScope;
}
export interface DirectoryGrantLease {
  readonly signal: AbortSignal;
  release(): void;
}
