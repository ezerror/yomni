import { expect, it } from "vitest";
import { handoffFailure } from "../ui/features/chat/terminal-handoff-failure";

it.each([
  "PENDING",
  "HISTORY",
  "UNLINKED",
  "UNSYNCED",
  "LIMIT",
  "EXPIRED",
  "PROCESS",
  "LISTEN",
  "CONNECT",
  "INITIALIZE",
  "MODEL",
  "REASONING",
  "FAST",
])(
  "maps %s after the panel IPC bridge has removed the original fields",
  (reason) => {
    const result = handoffFailure(
      "panel",
      new Error(
        "Error invoking remote method 'plugins:host-panel-open': Error: TERMINAL_" +
          reason +
          ": PRIVATE",
      ),
    );
    expect(result.key).toBe(
      "conversation.tabs.terminalFailure." + reason.toLowerCase(),
    );
    expect(result.event).toMatchObject({
      operation: "terminal.handoff.panel",
      code: "TERMINAL_" + reason,
    });
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|host-panel-open/);
  },
);

it("uses a safe fallback for unknown failures and retains the stage", () => {
  const failure = handoffFailure(
    "panel",
    new Error("TERMINAL_PRIVATE: PRIVATE"),
  );
  expect(failure.key).toBe("conversation.tabs.agentTerminalStartFailed");
  expect(failure.event.operation).toBe("terminal.handoff.panel");
  expect(JSON.stringify(failure)).not.toContain("PRIVATE");
});
