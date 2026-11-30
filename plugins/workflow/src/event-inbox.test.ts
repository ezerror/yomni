import { mkdtemp, rm } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it } from "vitest";
import { WorkflowEventInbox } from "./event-inbox";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    const child = relative(tmpdir(), root);
    if (isAbsolute(child) || !child.startsWith("yomni-event-fixture-"))
      throw new Error("Unexpected workflow event fixture");
    await rm(root, { recursive: true, force: true });
  }
});
async function fixture() {
  const path = await mkdtemp(join(tmpdir(), "yomni-event-fixture-"));
  roots.push(path);
  const inbox = new WorkflowEventInbox(path);
  await inbox.load();
  const trigger = await inbox.configure({
    projectId: "first",
    workflowId: "flow",
    connectorId: "source",
    name: "change",
    arguments: {},
  });
  return { inbox, trigger, path };
}
const occurrence = (eventId: string, cursor = eventId) => ({
  eventId,
  cursor,
  name: "change",
  data: { eventId },
  timestamp: "2026-11-30T00:00:00Z",
});

it("stores the cursor with the occurrence, deduplicates on restart, and retains FIFO order", async () => {
  const { inbox, trigger, path } = await fixture();
  expect(
    await inbox.receive(trigger.id, "first", "source", occurrence("one")),
  ).toBe(true);
  expect(
    await inbox.receive(trigger.id, "first", "source", occurrence("two")),
  ).toBe(true);
  expect((await inbox.claim(trigger.id))?.event.eventId).toBe("one");
  expect(await inbox.claim(trigger.id)).toBeUndefined();
  await inbox.close();
  const reopened = new WorkflowEventInbox(path);
  await reopened.load();
  expect(reopened.list("first")[0]?.cursor).toBe("two");
  expect(
    await reopened.receive(
      trigger.id,
      "first",
      "source",
      occurrence("one", "replay"),
    ),
  ).toBe(false);
  expect(reopened.list("first")[0]?.cursor).toBe("replay");
  expect(
    reopened.receipts("first", "flow").map(({ status }) => status),
  ).toEqual(["interrupted", "queued"]);
  expect(await reopened.retry(trigger.id, "one")).toBe(true);
  expect((await reopened.claim(trigger.id))?.event.eventId).toBe("one");
  await reopened.finish(trigger.id, "one", "completed", "executed-flow");
  expect((await reopened.claim(trigger.id))?.event.eventId).toBe("two");
  await reopened.close();
});

it("pauses without discarding accepted work and rejects another project, provider or event type", async () => {
  const { inbox, trigger } = await fixture();
  expect(
    await inbox.receive(trigger.id, "other", "source", occurrence("outside")),
  ).toBe(false);
  expect(
    await inbox.receive(trigger.id, "first", "other", occurrence("outside")),
  ).toBe(false);
  expect(
    await inbox.receive(trigger.id, "first", "source", {
      ...occurrence("outside"),
      name: "another",
    }),
  ).toBe(false);
  await inbox.receive(trigger.id, "first", "source", occurrence("before"));
  await inbox.setPaused("first", "flow", true);
  expect(await inbox.claim(trigger.id)).toBeUndefined();
  expect(
    await inbox.receive(trigger.id, "first", "source", occurrence("paused")),
  ).toBe(false);
  await inbox.setPaused("first", "flow", false);
  expect(inbox.list("first")[0]).toMatchObject({
    cursor: null,
    status: "waiting",
  });
  expect((await inbox.claim(trigger.id))?.event.eventId).toBe("before");
  await inbox.close();
});
