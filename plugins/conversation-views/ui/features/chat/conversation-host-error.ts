import type { RemoteHostError } from "@yomni/contracts";

/** The service bridge can revive the failure in a different frontend bundle.
 * Require its complete error envelope before treating a start as refused. */
export function isConversationHostError(value: unknown): value is RemoteHostError {
  return value !== null && typeof value === "object" &&
    "name" in value && value.name === "RemoteHostError" &&
    "message" in value && typeof value.message === "string" &&
    "code" in value && typeof value.code === "string" &&
    "source" in value && typeof value.source === "string" &&
    "retryable" in value && typeof value.retryable === "boolean";
}
