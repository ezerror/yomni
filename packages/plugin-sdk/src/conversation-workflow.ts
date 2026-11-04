import type { ServiceCallScope, ServiceHandle } from "@anypal/contracts/plugin";
import { isServiceCancellation } from "./abort";
import {
  CONVERSATION_WORKFLOW_QUERY_METHODS,
  CONVERSATION_WORKFLOW_WRITE_METHODS,
  CONVERSATION_WORKFLOW_EXECUTION_METHODS,
  CONVERSATION_WORKFLOW_QUEUE_METHODS,
  type ConversationWorkflowOperations,
  type ConversationWorkflowChange,
  type ConversationWorkflowSnapshot,
} from "@anypal/contracts/conversation-workflow";
export * from "@anypal/contracts/conversation-workflow";
export function conversationCleanupClient(
  handle: ServiceHandle,
  scope?: ServiceCallScope,
): import("@anypal/contracts/conversation-workflow").ConversationCleanupOperations & {
  changes(): AsyncIterableIterator<
    import("@anypal/contracts/conversation-workflow").ConversationCleanupChange
  >;
} {
  return {
    pending: () =>
      handle.call("pending", {}, scope) as Promise<
        readonly import("@anypal/contracts/conversation-workflow").ConversationWorkflowDeleted[]
      >,
    acknowledge: (sessionId, owner) =>
      handle.call("acknowledge", { sessionId, owner }, scope).then(() => {}),
    changes: () =>
      handle.subscribe("changed", scope) as AsyncIterableIterator<
        import("@anypal/contracts/conversation-workflow").ConversationCleanupChange
      >,
  };
}

export type ConversationWorkflowClient = ConversationWorkflowOperations & {
  onChanged(listener: (change: ConversationWorkflowChange) => void): () => void;
  onCreated(
    listener: (conversation: ConversationWorkflowSnapshot) => void,
  ): () => void;
  withScope(scope: ServiceCallScope): ConversationWorkflowClient;
};

/** Only a typed consumer of standard service handles. The workflow instance lives in its provider activation. */
export function conversationWorkflowClient(
  handles: {
    readonly query: ServiceHandle;
    readonly write?: ServiceHandle;
    readonly runs?: ServiceHandle;
    readonly queue?: ServiceHandle;
  },
  scope?: ServiceCallScope,
): ConversationWorkflowClient {
  const result = Object.fromEntries([]);
  for (const [methods, handle] of [
    [CONVERSATION_WORKFLOW_QUERY_METHODS, handles.query],
    [CONVERSATION_WORKFLOW_WRITE_METHODS, handles.write],
    [CONVERSATION_WORKFLOW_EXECUTION_METHODS, handles.runs],
    [CONVERSATION_WORKFLOW_QUEUE_METHODS, handles.queue],
  ] as const)
    for (const method of methods)
      result[method] = (...args: unknown[]) =>
        handle
          ? handle.call(method, { args }, scope)
          : Promise.reject(
              new Error(
                "Enable a conversation workflow provider and grant the required operation permissions before making this change",
              ),
            );
  function observe<T>(event: string, listener: (value: T) => void): () => void {
    const controller = new AbortController();
    const signal = scope?.signal
      ? AbortSignal.any([controller.signal, scope.signal])
      : controller.signal;
    let iterator = handles.query.subscribe(event, { ...scope, signal });
    void (async () => {
      while (!signal.aborted) {
        try {
          for await (const value of iterator) {
            try {
              listener(value as T);
            } catch (error) {
              console.warn("Conversation observer failed", error);
            }
          }
          return;
        } catch (error) {
          if (signal.aborted) return;
          const code = (error as { code?: string }).code;
          if (code !== "TIMEOUT" && code !== "BUFFER_OVERFLOW") throw error;
          iterator = handles.query.subscribe(event, { ...scope, signal });
        }
      }
    })().catch((error) => {
      if (!signal.aborted && !isServiceCancellation(error))
        console.warn("Conversation subscription ended", error);
    });
    return () => {
      controller.abort();
      void iterator.return?.();
    };
  }
  result.onChanged = (listener: (value: ConversationWorkflowChange) => void) =>
    observe("changed", listener);
  result.onCreated = (
    listener: (value: ConversationWorkflowSnapshot) => void,
  ) => observe("created", listener);
  result.withScope = (next: ServiceCallScope) =>
    conversationWorkflowClient(handles, next);
  return result as ConversationWorkflowClient;
}
