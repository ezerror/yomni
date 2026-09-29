import { RemoteHostError } from "@modera/contracts";

/** Stable queue feedback independent of Electron's wrapped exception text. */
export function queueManagementErrorKey(cause: unknown):
  | "queue.changed"
  | "queue.unavailable"
  | "queue.invalidState"
  | null {
  if (!(cause instanceof RemoteHostError) || cause.source !== "session-queue")
    return null;
  if (cause.code === "CONFLICT") return "queue.changed";
  if (cause.code === "NOT_FOUND") return "queue.unavailable";
  if (cause.code === "INVALID_STATE") return "queue.invalidState";
  return null;
}
