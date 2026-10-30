/** Electron may retain only the message when an IPC task rejection crosses processes. */
export function isModelTaskCancelled(cause: unknown): boolean {
  if (
    cause &&
    typeof cause === "object" &&
    "code" in cause &&
    cause.code === "TASK_CANCELLED"
  )
    return true;
  const message =
    cause instanceof Error
      ? cause.message
      : typeof cause === "string"
        ? cause
        : "";
  return /\bTASK_CANCELLED\b/.test(message);
}
