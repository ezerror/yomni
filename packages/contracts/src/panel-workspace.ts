/** JSON-only, versioned checkpoints. Never contain host tokens or executable commands. */
export interface PanelCheckpoint {
  version: number;
  data: unknown;
  /** Rejoin an explicitly retained native terminal. Never start a replacement. */
  reconnect?: true;
}
export interface PanelMetadata {
  /** Current content title; an empty value restores the localized launcher title. */
  title?: string;
  /** Optional site/content icon. */
  icon?: string;
  dirty?: boolean;
}
/** Bound to one panel in one workspace; it cannot open panels or grant permissions. */
export interface PanelWorkspaceApi {
  readonly restored?: PanelCheckpoint | undefined;
  /** User-initiated submission of the current scoped native composer draft. */
  submitDraft?(): Promise<void>;
  updateMetadata(value: PanelMetadata): void;
  saveState(value: PanelCheckpoint): void;
}
