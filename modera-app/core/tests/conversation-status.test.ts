import { expect, it } from "vitest";
import { conversationStatusIds } from "../apps/desktop/src/renderer/src/features/conversations/conversation-status";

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
        sessionId: "background",
        label: "task",
        startedAt: 1,
        stopping: false,
      },
      {
        id: "stopping",
        owner: "test",
        sessionId: "stopping",
        label: "task",
        startedAt: 1,
        stopping: true,
      },
    ],
    [
      {
        id: "failure",
        owner: "test",
        sessionId: "background-failed",
        label: "failed",
        failedAt: 1,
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
