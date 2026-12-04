import type { ServiceCallScope, ServiceHandle } from "@yomni/contracts/plugin";
import { sliceToolOutputPage, toolOutputPreview } from "@yomni/contracts";
import { isServiceCancellation } from "./abort";
import {
  CONVERSATION_WORKFLOW_QUERY_METHODS,
  CONVERSATION_WORKFLOW_WRITE_METHODS,
  CONVERSATION_WORKFLOW_EXECUTION_METHODS,
  CONVERSATION_WORKFLOW_QUEUE_METHODS,
  conversationWorkspaceMetadata,
  type ConversationWorkflowOperations,
  type ConversationWorkflowChange,
  type ConversationWorkflowSnapshot,
} from "@yomni/contracts/conversation-workflow";
export * from "@yomni/contracts/conversation-workflow";
export function conversationCleanupClient(
  handle: ServiceHandle,
  scope?: ServiceCallScope,
): import("@yomni/contracts/conversation-workflow").ConversationCleanupOperations & {
  changes(): AsyncIterableIterator<
    import("@yomni/contracts/conversation-workflow").ConversationCleanupChange
  >;
} {
  return {
    pending: () =>
      handle.call("pending", {}, scope) as Promise<
        readonly import("@yomni/contracts/conversation-workflow").ConversationWorkflowDeleted[]
      >,
    acknowledge: (sessionId, owner) =>
      handle.call("acknowledge", { sessionId, owner }, scope).then(() => {}),
    changes: () =>
      handle.subscribe("changed", scope) as AsyncIterableIterator<
        import("@yomni/contracts/conversation-workflow").ConversationCleanupChange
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
  // Version 1 providers may predate the narrower display queries.
  const query = <T>(method: string, args: unknown[], fallback: () => Promise<T>) =>
    (handles.query.call(method, { args }, scope) as Promise<T>).catch(
      (error: unknown) => {
        if ((error as { code?: string } | null)?.code === "METHOD")
          return fallback();
        throw error;
      },
    );
  const get: ConversationWorkflowClient["get"] = result.get;
  result.getSummary = (id: Parameters<typeof get>[0]) =>
    query("getSummary", [id], () => get(id));
  result.getWorkspaceMetadata = (id: Parameters<typeof get>[0]) =>
    query("getWorkspaceMetadata", [id], async () => {
      const value = await get(id);
      return value && !value.deletedAt ? conversationWorkspaceMetadata(value) : null;
    });
  result.getForDisplay = (id: Parameters<typeof get>[0]) =>
    query("getForDisplay", [id], async () => {
      const value = await get(id);
      return value && {
        ...value,
        messages: value.messages.map((message) => message.role === "tool"
          ? { ...message, ...toolOutputPreview(message.content) }
          : message),
      };
    });
  result.readToolOutput = (
    id: Parameters<typeof get>[0],
    messageId: string,
    offset: number,
  ) => query("readToolOutput", [id, messageId, offset], async () => {
    const message = (await get(id))?.messages.find(
      (item) => item.id === messageId && item.role === "tool",
    );
    return message ? sliceToolOutputPage(message.content, offset) : null;
  });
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
