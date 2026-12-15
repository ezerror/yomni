import { createHash } from "node:crypto";
import type { DiagnosticEvent } from "@yomni/contracts";
import { CodexUsageLimits } from "./codex-usage-limits";

type Frame = Record<string, unknown>;
function record(value: unknown): Frame | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Frame)
    : undefined;
}

function classify(error: Frame) {
  const info = error.codexErrorInfo;
  const [variant, fields] =
    typeof info === "string"
      ? [info, undefined]
      : (Object.entries(record(info) ?? {})[0] ?? []);
  const status = record(fields)?.httpStatusCode;
  return {
    variant,
    status:
      typeof status === "number" &&
      Number.isInteger(status) &&
      status >= 100 &&
      status < 600
        ? status
        : undefined,
  };
}

function fingerprint(error: Frame) {
  const text =
    typeof error.additionalDetails === "string"
      ? error.additionalDetails
      : error.message;
  return typeof text === "string" && text.length
    ? createHash("sha256").update(text).digest("hex")
    : undefined;
}

const http = new Set([
  "httpConnectionFailed",
  "responseStreamConnectionFailed",
  "responseStreamDisconnected",
  "responseTooManyFailedAttempts",
]);

// Owned by one runtime turn, after filtering foreign threads and subagents.
// Retry notifications can have a richer type than the terminal "other".
// Remember only a fingerprint, never keep or log the provider's text.
export class CodexTurnFailure {
  private retry?: {
    turnId: string;
    hash: string;
    info: ReturnType<typeof classify>;
  };
  readonly quota: CodexUsageLimits;
  constructor(localClock: boolean) {
    this.quota = new CodexUsageLimits(Date.now, localClock);
  }

  observeRetry(payload: Frame) {
    const error = record(payload.error);
    if (!error || typeof payload.turnId !== "string" || !payload.turnId) return;
    const info = classify(error);
    const hash = fingerprint(error);
    if (
      hash &&
      info.variant &&
      info.variant.length <= 128 &&
      info.variant !== "other"
    )
      this.retry = { turnId: payload.turnId, hash, info };
  }

  diagnostic(payload: Frame, turn: unknown): DiagnosticEvent | undefined {
    const error = record(payload.error);
    if (!error) return;
    let info = classify(error);
    if (
      info.variant === "other" &&
      this.retry &&
      turn === this.retry.turnId &&
      fingerprint(error) === this.retry.hash
    )
      info = this.retry.info;
    const { variant, status } = info;
    if (!variant) return;
    if (variant === "usageLimitExceeded")
      return this.quota.diagnostic({
        error: { ...error, codexErrorInfo: variant },
      });
    const failure = (kind: string, code: string): DiagnosticEvent => ({
      level: "error",
      operation: "cli.codex." + kind,
      code,
      ...(status !== undefined && { status }),
    });
    if (variant === "unauthorized" || (status === 401 && http.has(variant)))
      return failure("auth", "MODEL_CONNECTION_AUTH");
    if (
      variant === "rateLimitExceeded" ||
      (variant === "responseTooManyFailedAttempts" && status === 429)
    )
      return failure("throttle", "MODEL_CONNECTION_UNAVAILABLE");
    if (
      [
        "serverOverloaded",
        "flexUnavailable",
        "policyCapacityUnavailable",
      ].includes(variant)
    )
      return failure("overload", "MODEL_CONNECTION_UNAVAILABLE");
    if (variant === "modelNotFound")
      return failure("model", "MODEL_CONNECTION_MODEL");
  }
}
