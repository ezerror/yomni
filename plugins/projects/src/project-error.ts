import type { HostErrorCode } from "@anypal/contracts";

/** Domain failure payload; the transport decides how to present it. */
export class ProjectError extends Error {
  constructor(
    readonly code: HostErrorCode,
    readonly source: string,
    message: string,
    readonly retryable: boolean,
    cause?: unknown,
  ) {
    super(message, { cause });
    this.name = "ProjectError";
  }
}
