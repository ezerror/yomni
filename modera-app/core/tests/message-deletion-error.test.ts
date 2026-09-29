import { expect, it } from "vitest";
import { messageDeletionErrorKey } from "../apps/desktop/src/renderer/src/features/chat/message-deletion-error";
import { RemoteHostError } from "@modera/contracts";

it("maps typed run conflicts without parsing their message", () => {
  expect(messageDeletionErrorKey(new RemoteHostError("CONFLICT", "run", "busy", true)))
    .toBe("conversation.deleteRunUnresolved");
});

it.each([
  ["History changed; review the deletion again", "deleteHistoryChanged"],
  ["Wait for the current task to finish before deleting messages", "deleteRunUnresolved"],
  ["Finish or resolve the current run before deleting messages", "deleteRunUnresolved"],
  ["Cannot delete an incomplete tool round", "deleteToolBoundary"],
  ["Cannot split tool history", "deleteToolBoundary"],
  ["Message unavailable", "deleteUnavailable"],
  ["file locked", "deleteFailed"],
])("maps wrapped host error %s to an actionable localized message", (error, key) => {
  expect(messageDeletionErrorKey(new Error(`Error invoking remote method: ${error}`))).toBe(`conversation.${key}`);
});
