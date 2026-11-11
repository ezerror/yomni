export interface AssistantMemoryFailure {
  readonly reason:
    | "configuration"
    | "credentials"
    | "access"
    | "not_found"
    | "unsupported_parameters"
    | "output_limit"
    | "context_limit"
    | "rate_limit"
    | "timeout"
    | "connection"
    | "invalid_response"
    | "provider"
    | "unknown";
  readonly httpStatus?: number;
  readonly parameter?: string;
}

/** Keep prompts, endpoint bodies and credentials out of the UI and diagnostics. */
export function memoryFailure(error: unknown): AssistantMemoryFailure {
  const current =
    error && typeof error === "object"
      ? (error as {
          name?: string;
          kind?: string;
          message?: string;
          cause?: unknown;
        })
      : {};
  const message = typeof error === "string" ? error : (current.message ?? "");
  const marker = message.match(/YOMNI_MEMORY_MODEL_([a-z_]+)/)?.[1];
  const reasons = [
    "configuration",
    "credentials",
    "access",
    "not_found",
    "unsupported_parameters",
    "output_limit",
    "context_limit",
    "rate_limit",
    "timeout",
    "connection",
    "invalid_response",
    "provider",
    "unknown",
  ] as const;
  if (marker && (reasons as readonly string[]).includes(marker))
    return { reason: marker as AssistantMemoryFailure["reason"] };
  if (current.name === "ModelLimitError")
    return {
      reason: current.kind === "context" ? "context_limit" : "output_limit",
    };
  const httpStatus =
    Number(message.match(/\bHTTP\s+(\d{3})\b/i)?.[1]) || undefined;
  const status = httpStatus ? { httpStatus } : {};
  if (
    /safeStorage|decrypt|ciphertext|API key|api_key|credential|authentication/i.test(
      message,
    ) ||
    httpStatus === 401
  )
    return { reason: "credentials", ...status };
  if (httpStatus === 403) return { reason: "access", ...status };
  if (httpStatus === 404) return { reason: "not_found", ...status };
  if (httpStatus === 429) return { reason: "rate_limit", ...status };
  if (
    /unsupported.{0,50}param|unknown.{0,20}param|invalid_parameter|unsupported_parameter|custom.*parameters.*require|request fields/i.test(
      message,
    )
  ) {
    const parameter = message.match(
      /\b(max_tokens|max_completion_tokens|reasoning_effort|response_format|temperature)\b/,
    )?.[1];
    return {
      reason: "unsupported_parameters",
      ...status,
      ...(parameter ? { parameter } : {}),
    };
  }
  if (
    /timeout|timed out|TIMEOUT|TimeoutError/.test(message) ||
    current.name === "TimeoutError"
  )
    return { reason: "timeout", ...status };
  if (
    /configure.*model|choose.*model|selected reasoning|model.*unavailable|model.*不存在|模型.*配置|配置.*不存在/i.test(
      message,
    )
  )
    return { reason: "configuration", ...status };
  if (
    /JSON|parse|schema|no content|no text|empty response|no candidates array/i.test(
      message,
    )
  )
    return { reason: "invalid_response", ...status };
  if (
    /fetch failed|ECONN|ENOTFOUND|ERR_(?:NETWORK|CONNECTION|PROXY|NAME)|socket|network|Failed to fetch/i.test(
      message,
    )
  )
    return { reason: "connection", ...status };
  if (httpStatus) return { reason: "provider", ...status };
  if (current.cause && current.cause !== error) {
    const cause = memoryFailure(current.cause);
    if (cause.reason !== "unknown") return cause;
  }
  return { reason: "unknown" };
}
