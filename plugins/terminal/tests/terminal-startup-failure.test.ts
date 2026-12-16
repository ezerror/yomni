import { expect, it } from "vitest";
import { diagnosticError, terminalHandoffError } from "@yomni/contracts";
import { terminalStartupFailure } from "../src/panel";

it.each([
  ["EACCES", "TERMINAL_PERMISSION"],
  ["ENOENT", "TERMINAL_PATH"],
  ["ENOSPC", "TERMINAL_STORAGE"],
  ["TIMEOUT", "TERMINAL_TIMEOUT"],
])(
  "preserves %s for diagnostics but drops provider text at the panel boundary",
  (code, expected) => {
    const cause = Object.assign(new Error("PRIVATE"), { code });
    const failure = terminalStartupFailure(
      cause,
      true,
      new AbortController().signal,
    );
    expect(failure.code).toBe(expected);
    expect(failure.message).not.toContain("PRIVATE");
    expect(diagnosticError(failure).causes).toEqual([code]);
  },
);

it.each(["TERMINAL_LISTEN", "TERMINAL_CONNECT", "TERMINAL_INITIALIZE", "TERMINAL_MODEL", "TERMINAL_REASONING", "TERMINAL_FAST"] as const)(
  "preserves the %s startup stage and only safe underlying fields",
  (code) => {
    const error = Object.assign(new Error("PRIVATE"), { code: "ECONNRESET", syscall: "connect" });
    const failure = terminalStartupFailure(terminalHandoffError(code, "PRIVATE", error), false, new AbortController().signal);
    expect(diagnosticError(failure)).toMatchObject({ code, causes: ["ECONNRESET"], syscall: "connect" });
    expect(failure.message).not.toContain("PRIVATE");
  },
);

it("distinguishes preparing history, process launch, and host deadline", () => {
  const controller = new AbortController();
  const error = new Error("PRIVATE");
  const refused = terminalHandoffError("TERMINAL_UNSYNCED", "PRIVATE");
  expect(terminalStartupFailure(refused, false, controller.signal).code).toBe(
    "TERMINAL_UNSYNCED",
  );
  expect(terminalStartupFailure(error, false, controller.signal).code).toBe(
    "TERMINAL_PREPARE",
  );
  expect(terminalStartupFailure(error, true, controller.signal).code).toBe(
    "TERMINAL_PROCESS",
  );
  controller.abort(new DOMException("Deadline reached", "TimeoutError"));
  expect(terminalStartupFailure(error, false, controller.signal).code).toBe(
    "TERMINAL_TIMEOUT",
  );
});
