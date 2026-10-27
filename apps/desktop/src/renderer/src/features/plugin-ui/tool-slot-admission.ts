import type { RunEvent } from "@anypal/contracts";

/** Only authoritative record changes can make a previously missing slot admissible. */
export function toolSlotAdmissionChanged(
  event: RunEvent,
  binding: { sessionId: string; callId: string; phase: "approval" | "result" },
): boolean {
  if (event.sessionId !== binding.sessionId) return false;
  // Approval bindings use the approval ID, not the underlying tool call ID.
  const matches = (id: string | undefined) =>
    binding.phase === "approval" || id === binding.callId;
  switch (event.type) {
    case "run.started":
    case "run.completed":
    case "run.cancelled":
    case "run.failed":
      return true;
    case "tool.started":
      return matches(event.call.id);
    case "tool.finished":
      return matches(event.message.toolCallId);
    case "run.input.wait":
      return matches(event.toolCallId);
    case "run.step.saved":
      return (
        binding.phase === "approval" ||
        event.messages.some(
          (message) =>
            message.toolCallId === binding.callId ||
            message.toolCalls?.some((call) => call.id === binding.callId),
        )
      );
    default:
      return false;
  }
}
