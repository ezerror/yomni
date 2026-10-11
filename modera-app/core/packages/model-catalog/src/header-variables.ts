import { validateModelHeaders } from "./model-configuration";

/** Omit context-bound headers for discovery and connection tests. */
export function resolveHeaderVariables(
  headers: Readonly<Record<string, string>> = {},
  sessionId?: string,
): Record<string, string> {
  validateModelHeaders(headers);
  const result: Record<string, string> = {};
  const token =
    /\{\{(session_id|sessionId|conversation_id|conversationId)\}\}|\$\{(session_id|conversation_id)\}/g;
  for (const [name, value] of Object.entries(headers)) {
    if (!sessionId && new RegExp(token).test(value)) continue;
    result[name] = value.replace(token, () => sessionId ?? "");
  }
  validateModelHeaders(result);
  return result;
}
