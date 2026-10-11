import { expect, it } from "vitest";
import { RemoteHostError } from "@modera/contracts";
import { queueManagementErrorKey } from "../apps/desktop/src/renderer/src/features/chat/queue-management-error";

it.each([
  ["CONFLICT", "queue.changed"],
  ["NOT_FOUND", "queue.unavailable"],
  ["INVALID_STATE", "queue.invalidState"],
] as const)(
  "maps typed %s queue failures without parsing text",
  (code, key) => {
    expect(
      queueManagementErrorKey(
        new RemoteHostError(code, "session-queue", "opaque", false),
      ),
    ).toBe(key);
  },
);

it("does not misclassify another domain's error", () => {
  expect(
    queueManagementErrorKey(
      new RemoteHostError("CONFLICT", "plugin-config", "Queue changed", true),
    ),
  ).toBeNull();
});
