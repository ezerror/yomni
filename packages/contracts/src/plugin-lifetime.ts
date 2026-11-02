export type ResourcePhase =
  | "active"
  | "quiescing"
  | "draining"
  | "disposing"
  | "disposed";

export interface ResourceDrainOptions {
  /** Optional explicit deadline; omitted or 0 waits for cooperative cleanup. */
  readonly timeoutMs?: number;
}

/** A generation-specific authority granted only to registered finalizers. */
export interface PluginFinalizationLease {
  readonly generation: symbol;
  readonly signal: AbortSignal;
  readonly deadline: number;
  assertActive(): void;
}

/** A plugin, operation or UI instance owns its resources, without domain identities. */
export interface PluginLifetime {
  readonly signal: AbortSignal;
  readonly revokedSignal: AbortSignal;
  readonly phase: ResourcePhase;
  readonly generation: symbol;
  fork(signal?: AbortSignal): PluginLifetime;
  defer(dispose: () => void | Promise<void>): () => void;
  finalize(
    callback: (lease: PluginFinalizationLease) => void | Promise<void>,
  ): () => void;
  quiesce(reason?: unknown): void;
  drain(options?: ResourceDrainOptions): Promise<void>;
  revoke(reason?: unknown): void;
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
