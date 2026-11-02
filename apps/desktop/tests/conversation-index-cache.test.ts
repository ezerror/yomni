import { expect, it } from "vitest";
import { conversationOwner } from "./fixtures/conversation-owner";

it("serves concurrent authoritative catalog snapshots and changes them only after record commits", async () => {
  const owner = await conversationOwner();
  const lists = await Promise.all(
    Array.from({ length: 24 }, () => owner.records.list()),
  );
  expect(lists.every((items) => !items.length)).toBe(true);
  const record = await owner.records.create({
    title: "before",
    projectId: "p",
  });
  const items = await owner.records.list();
  expect(items[0]?.title).toBe("before");
  Object.assign(items[0]!, { title: "caller mutation" });
  expect((await owner.records.list())[0]?.title).toBe("before");
  await owner.records.commit({
    id: record.id,
    expectedRevision: record.revision,
    patch: { title: "after" },
  });
  expect((await owner.records.list())[0]?.title).toBe("after");
  const restarted = await owner.reopen();
  expect((await restarted.records.list())[0]?.title).toBe("after");
  expect((await restarted.conversations.catalog())[0]?.title).toBe("after");
});
