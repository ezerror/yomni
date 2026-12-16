import { CLI_RUN_ERRORS } from "./model-errors";
import { isTerminalHandoffCode, terminalHandoffCode } from "./terminal-handoff";
import { PTY_RETENTION_CODES } from "./process-commands";

/** Diagnostic events contain identifiers and numeric positions only, never user text or request payloads. */
export const DIAGNOSTICS_CONTRACT = {
  contract: "yomni.platform.diagnostics",
  apiVersion: 1,
  transport: "clone",
} as const;
export type DiagnosticRange = 1 | 24 | 168;
export interface DiagnosticEvent {
  operation: string;
  level: "info" | "warn" | "error";
  code?: string | undefined;
  frames?: string[] | undefined;
  attempt?: number | undefined;
  /** Optional v1 metadata. Never send a raw scope ID, URL or error message. */
  causes?: string[] | undefined;
  durationMs?: number | undefined;
  status?: number | undefined;
  /** A numeric JSON-RPC response code, independent of process exit and HTTP status. */
  rpcCode?: number | undefined;
  exitCode?: number | undefined;
  syscall?: string | undefined;
  reason?: string | undefined;
}
const errorCode =
  /^(?:E(?:ACCES|PERM|IO|BUSY|EXIST|NOENT|NOSPC|DQUOT|FBIG|NAMETOOLONG|NOTEMPTY|MFILE|NFILE|CONNRESET|TIMEDOUT|PIPE|CONNREFUSED|NOTFOUND|AI_AGAIN|HOSTUNREACH|NETUNREACH|ROFS|ISDIR|NOTDIR|INVAL|NOMEM|AGAIN|ADDRINUSE)|ABORT_ERR|CLOSED|INVALID_STATE|STORAGE_FAILED|CONNECTION_FAILED|CONFLICT|NOT_FOUND|MODEL_UNAVAILABLE|ATTACHMENT_UNAVAILABLE|UNSUPPORTED_ATTACHMENT|VISION_UNAVAILABLE|MODEL_CONNECTION_(?:AUTH|BALANCE|MODEL|RATE_LIMIT|REQUEST|UNAVAILABLE)|MODEL_(?:INPUT_IMAGE_BUDGET|INPUT_MEDIA_LIMIT|RESPONSE_REFUSED)|CORRUPT|TIMEOUT|UNAVAILABLE|PERMISSION|METHOD|CANCELLED|NETWORK|AbortError|QuotaExceededError|TypeError|RangeError|SyntaxError|TimeoutError|ZodError|Error|RemoteHostError|DataCloneError|ServiceError|ReferenceError|URIError|AggregateError|NotAllowedError|NetworkError|InvalidStateError|SecurityError|ChunkLoadError|MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|ERR_REQUIRE_ESM|ERR_INVALID_ARG_TYPE|ERR_INVALID_URL|ERR_STREAM_PREMATURE_CLOSE|UND_ERR_(?:CONNECT_TIMEOUT|HEADERS_TIMEOUT|SOCKET|BODY_TIMEOUT)|SQLITE_(?:BUSY|LOCKED|CORRUPT|IOERR|FULL|READONLY|CANTOPEN|CONSTRAINT)|BUFFER_OVERFLOW|CONCURRENT_PULL|DISABLED|INVALID_DECLARATIONS|DUPLICATE_PLUGIN|MISSING_PLUGIN|DISABLED_PLUGIN|DEPENDENCY_VERSION_MISMATCH|MISSING_BINDING|MISSING_SERVICE|CONTRACT_MISMATCH|VERSION_MISMATCH|TRANSPORT_MISMATCH|AMBIGUOUS_SERVICE|MISSING_PERMISSION_PROVIDER|AMBIGUOUS_PERMISSION_PROVIDER|CYCLE|DEPENDENCY_BLOCKED|STALE|DELETED|UNSAFE|HISTORY|CONTENDED|Other)$/;
const serviceCodes = new Set([
  ...PTY_RETENTION_CODES,
  ...CLI_RUN_ERRORS,
  "RpcRequestError",
  "AcpAgentError",
  "AcpRpcError",
  "AcpRequestTimeoutError",
  "AcpConnectionClosedError",
  "AcpInvalidResponseError",
  "AcpFrameTooLargeError",
  "ModelRequestFailedError",
  "ModelLimitError",
  "ModelStreamInterruptedError",
  "ModelResponseRefusedError",
  "MODEL_CONNECTION_RETIRED",
  "SSH_CLI_WORKSPACE_UNAVAILABLE",
  "SSH_CLI_UNSUPPORTED",
  "SSH_CODEX_NOT_FOUND",
  "SSH_CODEX_LOGIN_REQUIRED",
  "SSH_CLAUDE_NOT_FOUND",
  "SSH_CLAUDE_LOGIN_REQUIRED",
]);
export function diagnosticCode(value: unknown): string {
  return typeof value === "string" &&
    (errorCode.test(value) ||
      serviceCodes.has(value) ||
      isTerminalHandoffCode(value))
    ? value
    : "Other";
}

export function diagnosticSyscall(value: unknown) {
  return typeof value === "string" &&
    /^(?:open|read|write|stat|lstat|rename|unlink|rmdir|mkdir|readdir|scandir|copyfile|fsync|close|connect|getaddrinfo|spawn|listen|access|chmod|symlink|realpath|truncate)$/.test(
      value,
    )
    ? value
    : undefined;
}

const reasons = {
  "resize-observer-loop":
    /^ResizeObserver loop (?:limit exceeded|completed with undelivered notifications)\.?$/,
  "image-count": /MODEL_INPUT_IMAGE_BUDGET/,
  "payload-size": /MODEL_INPUT_MEDIA_LIMIT/,
  "output-limit": /output token limit/i,
  "partial-response": /MODEL_STREAM_INTERRUPTED\(text-partial\)/,
  "partial-tool-arguments":
    /MODEL_STREAM_INTERRUPTED\(tool-arguments-partial\)/,
  "tool-calls-complete": /MODEL_STREAM_INTERRUPTED\(tool-calls-complete\)/,
  "null-property":
    /cannot (?:read|set) propert(?:y|ies) of (?:undefined|null)/i,
  "not-function": /is not a function/i,
  "not-iterable": /is not iterable/i,
  "invalid-json": /unexpected (?:token|end of JSON)|not valid JSON/i,
  "stack-overflow": /maximum call stack size/i,
  "out-of-memory": /heap out of memory|allocation failed/i,
  "module-load":
    /cannot find module|failed to fetch dynamically imported module|loading chunk/i,
  network: /fetch failed|failed to fetch|network error|socket hang up/i,
  timeout: /timed? ?out|timeout/i,
  permission: /permission denied|access denied|permission required/i,
  "react-render":
    /minified react error|maximum update depth|invalid hook call|rendered (?:more|fewer) hooks/i,
  "invalid-declaration":
    /invalid (?:plugin|manifest|declaration)|undeclared|unrecognized key|registration does not match|unsupported contribution|access target operation/i,
  "invalid-service":
    /invalid service|duplicate service|service needs a contract|service name must start/i,
  "invalid-export": /must export activate/i,
  "missing-binding":
    /missing service binding|missing service:|service bindings changed/i,
  "context-limit":
    /context_length_exceeded|maximum context length|context window|too many tokens|prompt is too long/i,
  "model-empty":
    /finished without returning a visible reply|stream-empty|thinking-only/i,
  "task-budget": /RUN_(?:TOKEN|STEP|TIME)_BUDGET_EXCEEDED/i,
  "tool-checkpoint":
    /tool execution (?:call|checkpoint|history|commit)|tool result changed/i,
  "tool-image": /INVALID_TOOL_IMAGES|MODEL_INPUT_IMAGE_BUDGET/i,
  "service-clone": /structured-cloneable|could not be cloned/i,
  "storage-full": /no space left|disk full|quota exceeded/i,
  "state-conflict":
    /checkpoint conflicts|identity already exists|revision mismatch/i,
  "stream-interrupted":
    /MODEL_STREAM_INTERRUPTED|stream (?:interrupted|closed)|premature close/i,
  "request-rejected": /MODEL_REQUEST_REJECTED/,
  "request-uncertain": /MODEL_REQUEST_ACCEPTANCE_UNKNOWN/,
} as const;

export function diagnosticReason(value: unknown) {
  return typeof value === "string" && Object.hasOwn(reasons, value)
    ? value
    : undefined;
}

/** Reduce an exception before it crosses a plugin, renderer or storage boundary. */
export function diagnosticError(cause: unknown): Partial<DiagnosticEvent> {
  const codes: string[] = [];
  const result: Partial<DiagnosticEvent> = {};
  try {
    for (let depth = 0; depth < 5 && cause != null; depth++) {
      const error = cause as Record<string, unknown>;
      const message = (
        typeof cause === "string"
          ? cause
          : typeof error.message === "string"
            ? error.message
            : ""
      ).slice(0, 2048);
      const label = message.match(
        /^(?:Uncaught (?:\(in promise\) )?)?([A-Za-z_0-9]+)(?:\b|:)/,
      )?.[1];
      const code = diagnosticCode(
        terminalHandoffCode(message) ??
          (typeof error.code === "string" ? error.code : undefined) ??
          (error.name === "Error" && diagnosticCode(label) !== "Other"
            ? label
            : error.name) ??
          label ??
          "Error",
      );
      if (codes.at(-1) !== code) codes.push(code);
      if (
        error.inputRejection === "image-count" ||
        error.inputRejection === "payload-size"
      )
        result.reason ??= error.inputRejection;
      if (error.name === "ModelLimitError")
        result.reason ??=
          error.kind === "output" ? "output-limit" : "context-limit";
      result.reason ??= Object.keys(reasons).find((key) =>
        reasons[key as keyof typeof reasons].test(message),
      );
      result.syscall ??= diagnosticSyscall(error.syscall);
      const http = /\bHTTP(?: status)?\s+([45]\d\d)\b/i.exec(message);
      const status =
        error.httpStatus ??
        error.status ??
        error.statusCode ??
        (http ? Number(http[1]) : undefined);
      if (
        typeof status === "number" &&
        Number.isInteger(status) &&
        status >= 100 &&
        status <= 599
      )
        result.status ??= status;
      if (typeof error.stack === "string") {
        const frames = error.stack
          .slice(0, 8192)
          .split("\n")
          .slice(1, 12)
          .flatMap(
            (line) => line.match(/\b\d{1,8}:\d{1,8}(?=\)?\s*$)/)?.[0] ?? [],
          )
          .slice(0, 5);
        if (frames.length) result.frames = frames;
      }
      cause =
        error.cause ??
        (Array.isArray(error.errors) ? error.errors[0] : undefined);
    }
  } catch {
    // Foreign exceptions may have getters which throw.
  }
  result.code = codes.at(0) ?? "Error";
  if (codes.length > 1) result.causes = codes.slice(1);
  return result;
}
export interface DiagnosticSummary {
  bytes: number;
  files: number;
  days: number;
  maxBytes: number;
  version: string;
  platform: string;
  arch: string;
  verbose: boolean;
  dropped: number;
}
