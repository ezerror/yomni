import type { DiagnosticEvent } from "@yomni/contracts";
import { modelConnectionError } from "@yomni/contracts/model-inference";
import { AcpAgentError } from "../transport/acp/acp-errors";

// Return only fixed categories and a numeric status. Provider messages and
// details can include project data and must never become a diagnostic payload.
function failure(kind: string, status?: number): DiagnosticEvent {
  return {
    level:"error", operation:"cli.antigravity." + kind,
    code:kind === "auth" || kind === "auth.key" ? "MODEL_CONNECTION_AUTH" : modelConnectionError(status),
    ...(status && { status }),
  };
}

function provider(status: number, key = false) {
  return failure(key ? "auth.key" : status === 401 || status === 403 ? "auth" :
    status === 429 ? "rate-limit" : "provider", status);
}

const quotaFailure = /^(?:generating and executing: )?RESOURCE_EXHAUSTED \(code 429\):/;

export function executorFailure(line: string) {
  if (line.length > 16384 || !line.startsWith("⚠ agent executor error: ") || line.includes("\n")) return;
  if (quotaFailure.test(line.slice("⚠ agent executor error: ".length))) return provider(429);
  const code = /Error ([1-5]\d\d), Message: /.exec(line);
  if (!code) return;
  const start = line.indexOf(", Status: ", code.index + code[0].length);
  if (start === -1) return;
  const suffix = /^, Status: [A-Z_]+(?:, Details: (.*))?$/.exec(line.slice(start));
  if (!suffix) return;
  return provider(Number(code[1]), /\breason:API_KEY_[A-Z_]+/.test(suffix[1] ?? ""));
}

export function antigravityNotice(text: string) {
  const line = text.trim();
  if (line === "⚠ Model produced invalid output.") return "retry" as const;
  if (line === "API key not valid. Please pass a valid API key.") return failure("auth.key");
  if (line.startsWith("Agent connection was lost and could not be re-established: Failed to rebuild agent: "))
    return failure("session-lost");
  if (line.includes("\n")) return;
  if (line.startsWith("⚠ UNAUTHENTICATED (code 401): ")) return failure("auth", 401);
  if (line.startsWith("⚠ agent executor error: ") ||
      line.startsWith("Agent execution error: failed to create Gemini client: ")) {
    return executorFailure(line) ??
      failure(line.includes("failed to find default credentials") ? "auth" : "executor");
  }
}

export function antigravityRpcFailure(error: unknown, sessionId: string) {
  if (!(error instanceof AcpAgentError)) return;
  const data = error.data;
  const detail = typeof data === "string" ? data :
    data && typeof data === "object" && "message" in data && typeof data.message === "string" ? data.message : error.message;
  if ((sessionId && detail === "Session not found: " + sessionId) || detail.startsWith("Failed to rebuild agent: "))
    return failure("session-lost");
  const match = /^Cloud Code Assist API error \(([45]\d\d)\):/.exec(detail);
  if (match) return provider(Number(match[1]));
  if (error.code === -32000 || detail === "Authentication required") return failure("auth");
  if (quotaFailure.test(detail)) return provider(429);
  return failure("rpc");
}
