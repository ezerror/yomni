import {
  CLI_RUN_ERRORS,
  diagnosticError,
  reportedCliRunError,
  type CliRunError,
  type DiagnosticEvent,
} from "@yomni/contracts";
import { RpcRequestError } from "./transport/stdio-rpc";
import { CliTransportError } from "./transport/cli-transport-error";
import {
  AcpConnectionClosedError, AcpFrameTooLargeError, AcpInvalidResponseError,
  AcpRequestTimeoutError, AcpRpcError,
} from "./transport/acp/acp-errors";

// Translate method names to a small vocabulary. Neither a command line nor
// peer-supplied method names, payloads or sentences belong in the export.
function phase(method?: string) {
  switch (method) {
    case "spawn": return "launch";
    case "initialize": return "initialize";
    case "session/new": case "thread/start": return "open";
    case "session/load": case "thread/resume": case "resume": return "resume";
    case "turn/start": case "session/prompt": case "prompt": return "submit";
    case "turn/interrupt": case "session/cancel": return "stop";
    default: return "run";
  }
}

function issue(error: unknown, detail: Partial<DiagnosticEvent>, stage: string): CliRunError | undefined {
  const message = (typeof error === "string" ? error : error instanceof Error ? error.message : "").slice(0, 4096);
  if (error instanceof CliTransportError) return error.code;
  if (error instanceof AcpFrameTooLargeError || error instanceof AcpInvalidResponseError) return "CLI_PROTOCOL_INVALID";
  if (error instanceof AcpConnectionClosedError) return "CLI_SESSION_DISCONNECTED";
  if (error instanceof AcpRequestTimeoutError) return "CLI_SESSION_TIMEOUT";
  if (error instanceof RpcRequestError || error instanceof AcpRpcError) {
    if (/\bmodel\b.{0,200}\b(?:not (?:available|found|supported)|unavailable|does not exist)\b|\bunknown model\b/i.test(message))
      return "CLI_MODEL_UNAVAILABLE";
    if (error.code === 401 || (error.code === -32000 && error instanceof AcpRpcError) ||
        /\b(?:authentication required|not logged in|sign in again|token_revoked)\b/i.test(message))
      return "CLI_SESSION_AUTH";
    return stage === "initialize" || stage === "open" || stage === "resume"
      ? "CLI_SESSION_OPEN_FAILED" : "CLI_REQUEST_REFUSED";
  }
  const tagged = CLI_RUN_ERRORS.find(code => detail.code === code);
  if (tagged) return tagged;
  if (detail.code === "ETIMEDOUT" || detail.code === "TIMEOUT" || detail.code === "TimeoutError" ||
      /^CLI request timed out:|^Claude control request timed out:/.test(message)) return "CLI_SESSION_TIMEOUT";
  if (detail.code === "EPIPE" || detail.code === "ECONNRESET" ||
      /^(?:(?:Codex|Claude|The agent) disconnected before sending\.|(?:Claude )?CLI (?:disconnected|(?:input|connection) closed)|(?:socket|connection) (?:closed|reset)|disconnected$)/i.test(message))
    return "CLI_SESSION_DISCONNECTED";
  const reported = reportedCliRunError(message);
  if (reported) return reported;
  if (!message.trim() || !(error instanceof Error)) return "CLI_SESSION_FAILED";
}

/** Map a provider failure exactly once at the native service boundary.
 * Preserve existing typed domain errors and leave cancellation to the caller. */
export function cliRunFailure(error: unknown, adapter: string) {
  const detail = diagnosticError(error);
  // Some service transports reject with a plain object instead of an Error.
  // Restrict case folding to known failure tags, never a free-form sentence.
  if (typeof error === "object" && error !== null && Object.getOwnPropertyDescriptor(error, "code")?.value === "timeout") {
    detail.code = "TIMEOUT";
    detail.reason = "timeout";
  }
  const method = error instanceof RpcRequestError || error instanceof CliTransportError ||
    error instanceof AcpRequestTimeoutError || error instanceof AcpRpcError ? error.method : undefined;
  const code = issue(error, detail, phase(method));
  const stage = code === "CLI_EXECUTABLE_MISSING" || code === "CLI_COMMAND_NOT_RUNNABLE" ? "launch" :
    code === "CLI_RESULT_UNCONFIRMED" || code === "CLI_WORKSPACE_CHANGED" ? "preflight" : phase(method);
  const causes = [detail.code, ...(detail.causes ?? [])].filter((item): item is string =>
    !!item && item !== code && item !== "Error" && item !== "Other",
  );
  const rpcCode = error instanceof RpcRequestError || error instanceof AcpRpcError ? error.code : null;
  const event: DiagnosticEvent = {
    ...detail,
    operation: "cli." + adapter + "." + stage,
    level: "error",
    code: code ?? detail.code,
    ...(causes.length && code ? { causes: causes.slice(0, 4) } : {}),
    ...(rpcCode !== null && Number.isInteger(rpcCode) && rpcCode >= -2147483648 && rpcCode <= 2147483647
      ? { rpcCode } : {}),
    ...(error instanceof CliTransportError && error.exitCode !== undefined ? { exitCode: error.exitCode } : {}),
  };
  return { event, error: code ? Object.assign(new Error(code), { code }) : error };
}
