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
        readonly code: string;
        readonly source: string;
        readonly message: string;
        readonly retryable: boolean;
      };
    };

export class RemoteHostError extends Error {
  constructor(
    readonly code: string,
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

/** Failure-only carrier: Electron contextBridge strips custom Error fields. */
export interface HostBridgeError {
  readonly __yomniHostBridgeError: "v1";
  readonly name: "RemoteHostError" | "AbortError";
  readonly error: Extract<HostResult<never>, { ok: false }>["error"];
}

export function encodeHostBridgeError(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  if ("name" in value && value.name === "AbortError")
    return {
      __yomniHostBridgeError: "v1",
      name: "AbortError",
      error: {
        code: "CANCELLED",
        source: "plugin-service",
        message:
          "message" in value ? String(value.message) : "Request cancelled",
        retryable: false,
      },
    } satisfies HostBridgeError;
  if (
    "code" in value &&
    typeof value.code === "string" &&
    "source" in value &&
    typeof value.source === "string" &&
    "message" in value &&
    typeof value.message === "string" &&
    "retryable" in value &&
    typeof value.retryable === "boolean"
  )
    return {
      __yomniHostBridgeError: "v1",
      name: "RemoteHostError",
      error: {
        code: value.code,
        source: value.source,
        message: value.message,
        retryable: value.retryable,
      },
    } satisfies HostBridgeError;
  return value;
}

/** Never inspect a successful business value for an error-like shape. */
export function reviveHostBridgeError(value: unknown): unknown {
  if (
    !value ||
    typeof value !== "object" ||
    !("__yomniHostBridgeError" in value) ||
    value.__yomniHostBridgeError !== "v1" ||
    !("name" in value) ||
    (value.name !== "RemoteHostError" && value.name !== "AbortError") ||
    !("error" in value) ||
    !value.error ||
    typeof value.error !== "object"
  )
    return value;
  const error = value.error;
  if (
    !("code" in error) ||
    typeof error.code !== "string" ||
    !("source" in error) ||
    typeof error.source !== "string" ||
    !("message" in error) ||
    typeof error.message !== "string" ||
    !("retryable" in error) ||
    typeof error.retryable !== "boolean"
  )
    return value;
  const revived = new RemoteHostError(
    error.code,
    error.source,
    error.message,
    error.retryable,
  );
  revived.name = value.name;
  return revived;
}
