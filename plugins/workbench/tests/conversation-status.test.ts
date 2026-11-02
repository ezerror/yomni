import { expect, it } from "vitest";
import { conversationStatusIds } from "../src/frontend/features/conversations/conversation-status";

it("aggregates every row status, including running, failed and background tasks", () => {
  const ids = conversationStatusIds(
    new Set(["unread"]),
    {
      running: "running",
      waiting: "waiting",
      approval: "approval",
      failed: "failed",
    },
    [
      {
        id: "task",
        owner: "test",
        binding: { sessionId: "background" },
        title: "task",
        scope: "session",
        revision: 1,
        resultAvailable: false,
        startedAt: 1,
        status: "running",
      },
      {
        id: "stopping",
        owner: "test",
        binding: { sessionId: "stopping" },
        title: "task",
        scope: "session",
        revision: 1,
        resultAvailable: false,
        startedAt: 1,
        status: "cancelling",
      },
    ],
    [
      {
        id: "failure",
        owner: "test",
        binding: { sessionId: "background-failed" },
        title: "failed",
        scope: "session",
        revision: 1,
        status: "failed",
        resultAvailable: false,
        endedAt: 1,
      },
    ],
  );
  expect([...ids].sort()).toEqual([
    "approval",
    "background",
    "background-failed",
    "failed",
    "running",
    "stopping",
    "unread",
    "waiting",
  ]);
  expect(conversationStatusIds(new Set(), {}, [], []).size).toBe(0);
});
