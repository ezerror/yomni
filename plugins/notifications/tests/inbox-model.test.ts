import { expect, test } from "vitest";
import type { NotificationRecord } from "@yomni/contracts";
import { inboxItems } from "../ui/inbox-model";

const notice = (patch: Partial<NotificationRecord>): NotificationRecord => ({
  id: "one",
  title: "Result",
  body: "",
  source: "source",
  sourceLabel: "Source",
  createdAt: "2026-11-16T10:00:00Z",
  read: false,
  pending: false,
  level: "info",
  ...patch,
});
test("read requests remain in attention until their actual lifecycle ends", () => {
  const request = notice({ id: "request", pending: true, read: true });
  const result = notice({ id: "result", createdAt: "2026-11-16T11:00:00Z" });
  const ended = notice({
    id: "ended",
    resolvedAt: "2026-11-16T12:00:00Z",
    resolution: "expired",
  });
  expect(
    inboxItems([result, request, ended], "now").map((item) => item.id),
  ).toEqual(["request", "result"]);
  expect(
    inboxItems([result, request, ended], "history").map((item) => item.id),
  ).toEqual(["ended"]);
});
test("search and project/source filters compose without revealing internal identifiers in search", () => {
  const items = [
    notice({
      projectId: "internal-project",
      projectLabel: "Studio",
      source: "a",
    }),
    notice({ id: "two", source: "b" }),
  ];
  expect(
    inboxItems(items, "now", "studio", "internal-project", "a"),
  ).toHaveLength(1);
  expect(inboxItems(items, "now", "internal-project")).toHaveLength(0);
  expect(inboxItems(items, "now", "", "none").map((item) => item.id)).toEqual([
    "two",
  ]);
});

test("snoozed items are sorted by recovery time and share the Inbox filters", () => {
  const items = [
    notice({ id: "fresh", pending: true, read: true }),
    notice({
      id: "request",
      pending: true,
      read: true,
      snoozedUntil: "2026-11-16T11:00:00.000Z",
      projectId: "studio",
      source: "agent",
    }),
    notice({ id: "unread", snoozedUntil: "2026-11-16T10:30:00.000Z" }),
    notice({
      id: "ended",
      read: true,
      snoozedUntil: "2026-11-16T10:30:00.000Z",
    }),
  ];
  expect(inboxItems(items, "now").map((item) => item.id)).toEqual(["fresh"]);
  expect(inboxItems(items, "later").map((item) => item.id)).toEqual([
    "unread",
    "request",
  ]);
  expect(
    inboxItems(items, "later", "result", "studio", "agent").map(
      (item) => item.id,
    ),
  ).toEqual(["request"]);
  expect(inboxItems(items, "history").map((item) => item.id)).toEqual([
    "ended",
  ]);
});
