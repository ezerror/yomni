/** Internal IPC envelope; cancellation must not reject an Electron handler. */
export type ToolSlotReply =
  { status: "ok"; value: unknown } | { status: "cancelled" };
export function unwrapToolSlotReply(reply: ToolSlotReply): unknown {
  if (reply.status === "cancelled")
    throw new DOMException("Tool presentation closed", "AbortError");
  return reply.value;
}
