/** Stable failure codes for managed terminal providers. Never include launch data. */
const codes = [
  "TERMINAL_PENDING",
  "TERMINAL_UNLINKED",
  "TERMINAL_HISTORY",
  "TERMINAL_UNSYNCED",
  "TERMINAL_BUSY",
  "TERMINAL_SESSION",
  "TERMINAL_WORKSPACE",
  "TERMINAL_EXPIRED",
  "TERMINAL_EXECUTABLE",
  "TERMINAL_CONNECTION",
  "TERMINAL_MODEL",
  "TERMINAL_REASONING",
  "TERMINAL_FAST",
  "TERMINAL_UNAVAILABLE",
  "TERMINAL_LIMIT",
  "TERMINAL_TIMEOUT",
  "TERMINAL_PERMISSION",
  "TERMINAL_STORAGE",
  "TERMINAL_PATH",
  "TERMINAL_PREPARE",
  "TERMINAL_LISTEN",
  "TERMINAL_CONNECT",
  "TERMINAL_INITIALIZE",
  "TERMINAL_PROCESS",
] as const;

export type TerminalHandoffCode = (typeof codes)[number];
const known = new Set<string>(codes);
export function isTerminalHandoffCode(
  value: unknown,
): value is TerminalHandoffCode {
  return typeof value === "string" && known.has(value);
}

// The IPC bridge may retain only the Error message, with an Electron prefix.
export function terminalHandoffCode(message: string) {
  const tag = /\b(TERMINAL_[A-Z_]+):/.exec(message.slice(0, 2048))?.[1];
  return isTerminalHandoffCode(tag) ? tag : undefined;
}

export function terminalHandoffError(
  code: TerminalHandoffCode,
  description: string,
  cause?: unknown,
) {
  return Object.assign(new Error(code + ": " + description, { cause }), {
    code,
  });
}

/** Translate only classified fields. Never display a provider's message. */
export function terminalFailureCode(
  detail: Partial<import("./diagnostics").DiagnosticEvent>,
): TerminalHandoffCode | undefined {
  for (const code of [detail.code, ...(detail.causes ?? [])]) {
    if (isTerminalHandoffCode(code)) return code;
    switch (code) {
      case "ENOSPC":
      case "EDQUOT":
      case "SQLITE_FULL":
        return "TERMINAL_STORAGE";
      case "EACCES":
      case "EPERM":
      case "PERMISSION":
        return "TERMINAL_PERMISSION";
      case "TIMEOUT":
      case "ETIMEDOUT":
      case "TimeoutError":
        return "TERMINAL_TIMEOUT";
      case "ENOENT":
      case "ENOTDIR":
        return "TERMINAL_PATH";
      case "DISABLED":
      case "UNAVAILABLE":
        return "TERMINAL_UNAVAILABLE";
      case "MODEL_UNAVAILABLE":
        return "TERMINAL_CONNECTION";
    }
  }
  if (detail.reason === "timeout") return "TERMINAL_TIMEOUT";
  if (detail.reason === "permission") return "TERMINAL_PERMISSION";
  if (detail.reason === "storage-full") return "TERMINAL_STORAGE";
}
