import { expect, it } from "vitest";
import {
  MessageChangeError,
  messageChangeErrorKey,
  messageDeletionErrorKey,
} from "../ui/features/chat/message-deletion-error";
import { RemoteHostError } from "@yomni/contracts";

it("shows local edit guidance while keeping remote errors out of the message", () => {
  expect(
    messageChangeErrorKey(new MessageChangeError("conversation.editLinked")),
  ).toBe("conversation.editLinked");
  expect(
    messageChangeErrorKey(
      new RemoteHostError(
        "CONFLICT",
        "message-deletion-revision",
        "fixture",
        true,
      ),
    ),
  ).toBe("conversation.editHistoryChanged");
  expect(
    messageChangeErrorKey(
      new RemoteHostError(
        "INVALID_STATE",
        "message-deletion-tools",
        "fixture",
        false,
      ),
    ),
  ).toBe("conversation.editToolBoundary");
  expect(
    messageChangeErrorKey(
      new RemoteHostError("STORAGE_FAILED", "records", "private text", false),
    ),
  ).toBe("conversation.editFailed");
});

it("maps typed run conflicts without parsing their message", () => {
  expect(
    messageDeletionErrorKey(
      new RemoteHostError("CONFLICT", "run", "busy", true),
    ),
  ).toBe("conversation.deleteRunUnresolved");
});

it.each([
  ["CONFLICT", "message-deletion-run", "deleteRunUnresolved"],
  ["CONFLICT", "message-deletion-revision", "deleteHistoryChanged"],
  ["INVALID_STATE", "message-deletion-tools", "deleteToolBoundary"],
  ["NOT_FOUND", "message-deletion", "deleteUnavailable"],
] as const)(
  "maps %s from %s without reading its message",
  (code, source, key) => {
    expect(
      messageDeletionErrorKey(
        new RemoteHostError(code, source, "opaque", false),
      ),
    ).toBe(`conversation.${key}`);
  },
);

it("does not infer an unknown typed error from its message", () => {
  expect(
    messageDeletionErrorKey(
      new RemoteHostError("STORAGE_FAILED", "storage", "History changed", true),
    ),
  ).toBe("conversation.deleteFailed");
});

it.each([
  ["History changed; review the deletion again", "deleteHistoryChanged"],
  [
    "Wait for the current task to finish before deleting messages",
    "deleteRunUnresolved",
  ],
  [
    "Finish or resolve the current run before deleting messages",
    "deleteRunUnresolved",
  ],
  ["Cannot delete an incomplete tool round", "deleteToolBoundary"],
  ["Cannot split tool history", "deleteToolBoundary"],
  ["Message unavailable", "deleteUnavailable"],
  ["file locked", "deleteFailed"],
])(
  "maps wrapped host error %s to an actionable localized message",
  (error, key) => {
    expect(
      messageDeletionErrorKey(
        new Error(`Error invoking remote method: ${error}`),
      ),
    ).toBe(`conversation.${key}`);
  },
);
