/** Internal IPC envelope; lifecycle cancellation is an expected reply. */
export type HostPanelReply =
  | { status: "ok"; value: unknown }
  | { status: "cancelled" };

export function unwrapHostPanelReply(reply: HostPanelReply): unknown {
  if (reply.status === "cancelled")
    throw new DOMException("Panel request cancelled", "AbortError");
  return reply.value;
}
