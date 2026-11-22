import type { ModelProtocol } from "@yomni/contracts/model-profiles";
import { resolveHeaderVariables } from "@yomni/model-catalog";
export function modelsEndpoint(
  baseUrl: string,
  protocol: ModelProtocol,
): string {
  const value = baseUrl.trim().replace(/\/+$/, "");
  if (/\/(chat\/completions|messages|responses)$/i.test(value))
    return value.replace(
      /\/(chat\/completions|messages|responses)$/i,
      "/models",
    );
  if (/\/v1(beta)?$/i.test(value)) return `${value}/models`;
  return protocol === "anthropic-messages"
    ? `${value}/v1/models`
    : `${value}/models`;
}
export function completionEndpoint(
  baseUrl: string,
  protocol: ModelProtocol,
): string {
  const value = baseUrl.trim().replace(/\/+$/, "");
  if (protocol === "openai-responses")
    return /\/responses$/i.test(value) ? value : `${value}/responses`;
  if (protocol === "anthropic-messages")
    return /\/messages$/i.test(value)
      ? value
      : /\/v1$/i.test(value)
        ? `${value}/messages`
        : `${value}/v1/messages`;
  return /\/chat\/completions$/i.test(value)
    ? value
    : `${value}/chat/completions`;
}
export function headers(
  input: Readonly<Record<string, string>> = {},
  requestId?: string,
): Record<string, string> {
  const result: Record<string, string> = {};
  // Configured affinity templates resolve only from the caller's opaque key.
  for (const [name, value] of Object.entries(
    resolveHeaderVariables(input, requestId),
  )) {
    if (
      !/^[!#$%&'*+.^_`|~0-9a-z-]+$/i.test(name) ||
      /^(authorization|proxy-authorization|cookie|set-cookie|host|content-length|content-type|connection|transfer-encoding|x-api-key|api-key)$/i.test(
        name,
      ) ||
      /[\r\n]/.test(value) ||
      value.length > 2000
    )
      throw new Error("Invalid custom model header");
    if (!requestId && /\{\{requestId\}\}/.test(value)) continue;
    result[name] = value.replaceAll("{{requestId}}", requestId ?? "");
  }
  return result;
}
