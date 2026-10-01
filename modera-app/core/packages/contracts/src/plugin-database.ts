/** Optional service binding used by the database plugin for local project-file databases. */
export const PROJECT_DATABASE_DRIVER_CONTRACT = {
  contract: "modera.project-database-driver",
  apiVersion: 1,
} as const;
export interface ProjectDatabaseRequest {
  /** Canonical existing file resolved within the caller's project. */
  readonly path: string;
  readonly action: "schema" | "query";
  readonly sql?: string;
  readonly params: readonly (string | number | null)[];
  readonly limit: number;
}
export interface ProjectDatabaseResult {
  readonly columns?: readonly string[];
  readonly rows?: readonly Readonly<Record<string, unknown>>[];
  readonly truncated?: boolean;
  readonly changes?: number | string;
  readonly lastInsertRowid?: string;
}
/** Services offer `read` (workspace.read) and `write` (workspace.read + workspace.write).
 * Drivers must honor cancellation, parameter binding, bounded results and transactional writes.
 * The host service registry enforces declared permissions and project availability.
 */
