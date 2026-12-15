import {
  diagnosticError,
  terminalFailureCode,
  type DiagnosticEvent,
} from "@yomni/contracts";

export type HandoffStage =
  | "panel"
  | "resolve"
  | "return"
  | "history"
  | "catalog";

/** Project once so the toast and the diagnostic event describe the same failure. */
export function handoffFailure(stage: HandoffStage, cause: unknown) {
  const detail = diagnosticError(cause);
  const code = terminalFailureCode(detail);
  const event: DiagnosticEvent = {
    ...detail,
    operation: "terminal.handoff." + stage,
    level: "error",
  };
  const key = code
    ? "conversation.tabs.terminalFailure." +
      code.slice("TERMINAL_".length).toLowerCase()
    : stage === "panel"
      ? "conversation.tabs.agentTerminalStartFailed"
      : "conversation.tabs.agentHandoffFailed";
  return { event, key };
}
