/** plugin.files.commands:8. Versions are opaque and must be returned unchanged. */
export interface FileSnapshotResult {
  readonly content: string;
  readonly version: string;
  readonly mode: number;
  readonly size: number;
}
export interface FileSnapshotInput {
  readonly operation: "snapshot";
  readonly path: string;
  readonly maxBytes?: number;
}
export interface FileVersionPrecondition {
  readonly path: string;
  /** null requires the target to remain absent. */
  readonly expectedVersion: string | null;
}
export interface FileCommitChange extends FileVersionPrecondition {
  /** Standard base64 of the exact bytes to publish. */
  readonly content: string;
}
export interface FileCommitInput {
  readonly operation: "commit";
  /** Existing fs command envelope; every actual batch path is authorized separately. */
  readonly path: string;
  readonly changes: readonly FileCommitChange[];
  readonly observed?: readonly FileVersionPrecondition[];
}
export interface FileCommitResult {
  readonly applied: true;
  readonly count: number;
}
