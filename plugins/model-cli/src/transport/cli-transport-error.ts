import type { CliRunError } from "@yomni/contracts";

/** Local transport facts. Do not reconstruct these from peer JSON. */
export class CliTransportError extends Error {
  constructor(
    readonly code: CliRunError,
    message: string,
    readonly method?: string,
    readonly exitCode?: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }

  forRequest(method: string) {
    return this.method ? this : new CliTransportError(this.code, this.message, method, this.exitCode, { cause: this.cause });
  }
}

export function cliExitError(message: string, exitCode?: number | null) {
  return new CliTransportError("CLI_SESSION_DISCONNECTED", message, undefined, exitCode ?? undefined);
}

export function cliSpawnError(error: NodeJS.ErrnoException) {
  return new CliTransportError(
    error.code === "ENOENT" ? "CLI_EXECUTABLE_MISSING" : "CLI_COMMAND_NOT_RUNNABLE",
    "Cannot start CLI", "spawn", undefined, { cause: error },
  );
}
