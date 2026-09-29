import { RemoteHostError } from "@modera/contracts";

/** Typed host conflicts survive IPC; retain legacy text mapping for other deletion failures. */
export function messageDeletionErrorKey(cause: unknown): string {
  if (cause instanceof RemoteHostError && cause.code === "CONFLICT" && cause.source === "run")
    return "conversation.deleteRunUnresolved";
  const error = String(cause);
  if (error.includes("History changed")) return "conversation.deleteHistoryChanged";
  if (error.includes("current run") || error.includes("current task")) return "conversation.deleteRunUnresolved";
  if (error.includes("tool round") || error.includes("tool history")) return "conversation.deleteToolBoundary";
  if (error.includes("unavailable") || error.includes("no user turn")) return "conversation.deleteUnavailable";
  return "conversation.deleteFailed";
}
