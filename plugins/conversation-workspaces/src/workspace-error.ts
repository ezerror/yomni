import type { HostErrorCode } from "@anypal/contracts";
export class HostError extends Error {
  constructor(
    readonly code: HostErrorCode,
    readonly source: string,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "HostError";
  }
}
