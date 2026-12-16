import { expect, it } from "vitest";
import { RemoteHostError, encodeHostBridgeError, reviveHostBridgeError } from "@yomni/contracts";
import { messageChangeErrorKey } from "../ui/features/chat/message-deletion-error";
import { queueManagementErrorKey } from "../ui/features/chat/queue-management-error";
import { runStartErrorKey } from "../ui/features/chat/run-start-receipt";

// A frontend service and its caller can each ship a different copy of
// @yomni/contracts. Emulate the sender's constructor after the IPC round trip.
function fromService(code: string, source: string) {
  const response = encodeHostBridgeError(new RemoteHostError(code, source, "private", false));
  const error = reviveHostBridgeError(structuredClone(response)) as Error;
  class ServiceError extends Error {}
  Object.setPrototypeOf(error, ServiceError.prototype);
  expect(error).not.toBeInstanceOf(RemoteHostError);
  return error;
}

it.each([
  ["MODEL_UNAVAILABLE", "run", "queue.chooseModel"],
  ["ATTACHMENT_UNAVAILABLE", "run", "conversation.startAttachmentUnavailable"],
  ["CONFLICT", "run-hook", "conversation.startHookRefused"],
  ["INVALID_STATE", "run-submission-storage", "conversation.startStorageUnavailable"],
  ["INVALID_STATE", "run-submission", "conversation.startUnconfirmed"],
])("maps the %s refusal from a separate %s bundle", (code, source, expected) => {
  expect(runStartErrorKey(fromService(code, source))).toBe(expected);
});

it("keeps the edit and queue failure reasons across frontend bundles", () => {
  expect(messageChangeErrorKey(fromService("CONFLICT", "message-deletion-revision")))
    .toBe("conversation.editHistoryChanged");
  expect(queueManagementErrorKey(fromService("CONFLICT", "session-queue"))).toBe("queue.changed");
});

it.each([
  new Error("RemoteHostError: MODEL_UNAVAILABLE"),
  Object.assign(new Error("transport"), { code: "MODEL_UNAVAILABLE", source: "run", retryable: false }),
  { name: "RemoteHostError", message: "no source", code: "MODEL_UNAVAILABLE", retryable: false },
  { name: "RemoteHostError", message: "incomplete", source: "run", code: "MODEL_UNAVAILABLE" },
  { name: "AbortError", message: "late", source: "run", code: "MODEL_UNAVAILABLE", retryable: false },
])("does not turn an incomplete or cancelled receipt into a refusal (%#)", cause => {
  expect(runStartErrorKey(cause)).toBe("conversation.startUnconfirmed");
});
