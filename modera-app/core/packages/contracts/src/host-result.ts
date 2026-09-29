export type HostErrorCode =
  | "NOT_FOUND"
  | "CONNECTION_FAILED"
  | "STORAGE_FAILED"
  | "INVALID_STATE"
  | "CONFLICT"
  | "MODEL_UNAVAILABLE"
  | "ATTACHMENT_UNAVAILABLE"
  | "UNSUPPORTED_ATTACHMENT"
  | "VISION_UNAVAILABLE";

export type HostResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly error: {
        readonly code: HostErrorCode;
        readonly source: string;
        readonly message: string;
        readonly retryable: boolean;
      };
    };

export class RemoteHostError extends Error {
  constructor(
    readonly code: HostErrorCode,
    readonly source: string,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "RemoteHostError";
  }
}

export function unwrapHostResult<T>(result: HostResult<T>): T {
  if (result.ok) return result.value;
  const { code, source, message, retryable } = result.error;
  throw new RemoteHostError(code, source, message, retryable);
}
