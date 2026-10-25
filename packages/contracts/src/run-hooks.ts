/** Host-owned run lifecycle events shared by built-in and installed plugins. */
export interface RunHookContext {
  readonly projectId: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly workspacePath?: string;
  readonly signal: AbortSignal;
}

export interface PromptHookRequest extends RunHookContext {
  readonly content: string;
  readonly queued: boolean;
}

export interface SessionCreatedHookEvent {
  readonly projectId: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly workspacePath?: string;
  readonly signal: AbortSignal;
}

/** Delivered only after the terminal state has been durably saved. */
export interface RunFinishedHookEvent extends RunHookContext {
  readonly status: "completed" | "cancelled" | "failed";
  readonly content?: string;
  readonly error?: string;
}

export interface RunHookContribution {
  /** IDs are local to the owning plugin. */
  readonly id: string;
  readonly order?: number;
  /** A reason (or false) rejects the prompt before it is saved or sent. */
  readonly beforePrompt?: (
    request: PromptHookRequest,
  ) => Promise<boolean | string | void>;
  readonly sessionCreated?: (event: SessionCreatedHookEvent) => Promise<void>;
  readonly runFinished?: (event: RunFinishedHookEvent) => Promise<void>;
}
