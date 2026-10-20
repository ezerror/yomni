/** Display metadata only. Full file contents remain in the providing plugin. */
export interface RunChangedFile {
  readonly path: string;
  readonly resource?: string;
  /** Optional opaque resource for the provider's lightweight hover panel. */
  readonly previewResource?: string;
  readonly status: "added" | "modified" | "deleted";
  readonly added: number;
  readonly removed: number;
  readonly unavailable?: string;
}
export interface RunChangesSummary {
  readonly owner: string;
  readonly runId: string;
  readonly panelId: string;
  readonly resource: string;
  readonly files: readonly RunChangedFile[];
  readonly added: number;
  readonly removed: number;
  readonly incomplete?: boolean;
}
export type RunChangesCommands = {
  execute(id: string, input: unknown): Promise<unknown>;
};
export interface RunChangesContext {
  /** Host-bound command access for this capture phase; absent on legacy hosts. */
  readonly commands?: RunChangesCommands;
  readonly projectId: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly workspacePath?: string;
  readonly signal: AbortSignal;
}
export interface RunChangesCapture {
  /** Called once before committing the terminal message, including stop/failure. */
  finish(
    signal: AbortSignal,
    commands?: RunChangesCommands,
  ): Promise<Omit<RunChangesSummary, "owner" | "runId"> | undefined>;
  dispose?(): void;
}
export interface RunChangesContribution {
  /** Capture before the agent executes. Return undefined for unsupported workspaces. */
  begin(context: RunChangesContext): Promise<RunChangesCapture | undefined>;
}
/** Host orchestration port; a provider owns full snapshots and comparison. */
export type BeginRunChanges = (context: RunChangesContext) => Promise<{
  finish(): Promise<readonly RunChangesSummary[]>;
  dispose(): void;
}>;
