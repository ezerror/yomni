/** Electron wraps IPC errors; match only host-authored deletion error markers. */
export function messageDeletionErrorKey(cause: unknown): string {
  const error = String(cause);
  if (error.includes("History changed")) return "conversation.deleteHistoryChanged";
  if (error.includes("current run") || error.includes("current task")) return "conversation.deleteRunUnresolved";
  if (error.includes("tool round") || error.includes("tool history")) return "conversation.deleteToolBoundary";
  if (error.includes("unavailable") || error.includes("no user turn")) return "conversation.deleteUnavailable";
  return "conversation.deleteFailed";
}
