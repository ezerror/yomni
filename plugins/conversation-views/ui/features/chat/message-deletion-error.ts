import { isConversationHostError } from "./conversation-host-error";

export class MessageChangeError extends Error {
  constructor(readonly key: string) {
    super(key);
  }
}

export function messageChangeErrorKey(cause: unknown): string {
  if (cause instanceof MessageChangeError) return cause.key;
  const key = messageDeletionErrorKey(cause);
  if (key === "conversation.deleteHistoryChanged")
    return "conversation.editHistoryChanged";
  if (key === "conversation.deleteToolBoundary")
    return "conversation.editToolBoundary";
  return key === "conversation.deleteFailed" ? "conversation.editFailed" : key;
}

/** Expected deletion failures cross IPC by code/source, independent of message text. */
export function messageDeletionErrorKey(cause: unknown): string {
  if (isConversationHostError(cause)) {
    if (
      cause.code === "CONFLICT" &&
      ["run", "message-deletion-run"].includes(cause.source)
    )
      return "conversation.deleteRunUnresolved";
    if (
      cause.code === "CONFLICT" &&
      cause.source === "message-deletion-revision"
    )
      return "conversation.deleteHistoryChanged";
    if (
      cause.code === "INVALID_STATE" &&
      cause.source === "message-deletion-tools"
    )
      return "conversation.deleteToolBoundary";
    if (cause.code === "NOT_FOUND" && cause.source === "message-deletion")
      return "conversation.deleteUnavailable";
    return "conversation.deleteFailed";
  }
  const error = String(cause);
  if (error.includes("History changed"))
    return "conversation.deleteHistoryChanged";
  if (error.includes("current run") || error.includes("current task"))
    return "conversation.deleteRunUnresolved";
  if (error.includes("tool round") || error.includes("tool history"))
    return "conversation.deleteToolBoundary";
  if (error.includes("unavailable") || error.includes("no user turn"))
    return "conversation.deleteUnavailable";
  return "conversation.deleteFailed";
}
