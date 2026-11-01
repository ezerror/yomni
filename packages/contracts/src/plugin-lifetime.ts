/** A plugin, operation or UI instance owns its resources, without domain identities. */
export interface PluginLifetime {
  readonly signal: AbortSignal;
  fork(signal?: AbortSignal): PluginLifetime;
  defer(dispose: () => void | Promise<void>): () => void;
  dispose(reason?: unknown): Promise<void>;
}

/** Business adapters may extend this; the substrate only owns cancellation. */
export interface PluginCallContext {
  readonly signal: AbortSignal;
}

/** Describes an invocation without requiring a conversation or workspace. */
export interface PluginCallRequest {
  readonly id: string;
  readonly locale: string;
}
