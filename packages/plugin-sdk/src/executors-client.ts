import type {
  ConversationExecutorCatalog,
  ConversationExecutorRef,
  ConversationExecutorResolutionResult,
  ServiceCallScope,
  ServiceHandle,
} from "@anypal/contracts";

/** Reads the real catalog owner; it does not construct a second registry in its caller. */
export class ExecutorCatalogClient {
  constructor(private readonly handle: ServiceHandle) {}
  list(context: ServiceCallScope = {}): Promise<ConversationExecutorCatalog> {
    return this.handle.call(
      "list",
      { ...(context.projectId ? { projectId: context.projectId } : {}) },
      this.scope(context),
    ) as Promise<ConversationExecutorCatalog>;
  }
  /** Subscribe before reading the catalog to retain changes during the initial load. */
  changes(context: ServiceCallScope = {}): AsyncIterableIterator<unknown> {
    return this.handle.subscribe("changed", this.scope(context));
  }
  resolve(
    reference: ConversationExecutorRef,
    context: ServiceCallScope = {},
  ): Promise<ConversationExecutorResolutionResult> {
    return this.handle.call(
      "resolve",
      {
        reference,
        ...(context.projectId ? { projectId: context.projectId } : {}),
        ...(context.sessionId ? { sessionId: context.sessionId } : {}),
      },
      this.scope(context),
    ) as Promise<ConversationExecutorResolutionResult>;
  }
  private scope(context: ServiceCallScope): ServiceCallScope {
    return {
      ...(context.projectId ? { projectId: context.projectId } : {}),
      ...(context.sessionId ? { sessionId: context.sessionId } : {}),
      ...(context.signal ? { signal: context.signal } : {}),
    };
  }
}
