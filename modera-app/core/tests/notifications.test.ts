import { afterEach, expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotificationStore } from "../apps/desktop/src/main/notifications/notification-store";
import { NotificationService } from "../apps/desktop/src/main/notifications/notification-service";
import { notificationDelivery } from "../apps/desktop/src/main/notifications/notification-policy";

const directories: string[] = [];
afterEach(async () => {
  for (const dir of directories.splice(0))
    await rm(dir, { recursive: true, force: true });
});
async function fixture() {
  const directory = await mkdtemp(
    join(tmpdir(), "modera-system-notifications-"),
  );
  directories.push(directory);
  const store = new NotificationStore(join(directory, "notifications.json"));
  await store.initialize();
  return {
    store,
    service: new NotificationService(store),
    file: join(directory, "notifications.json"),
  };
}
test("persists before delivery and deduplicates concurrent notifications by owner/project/key", async () => {
  const { service, file } = await fixture();
  let published = 0;
  service.subscribe((_snapshot, item) => {
    if (item) published++;
  });
  const items = await Promise.all(
    Array.from({ length: 8 }, () =>
      service.publish(
        "one",
        "One",
        { title: "Ready", body: "", key: "job" },
        "project",
      ),
    ),
  );
  expect(new Set(items.map((item) => item.id)).size).toBe(1);
  expect(published).toBe(1);
  await service.publish(
    "two",
    "Two",
    { title: "Ready", body: "", key: "job" },
    "project",
  );
  await service.publish(
    "one",
    "One",
    { title: "Ready", body: "", key: "job" },
    "other",
  );
  const reloaded = new NotificationStore(file);
  await reloaded.initialize();
  expect(reloaded.snapshot().items).toHaveLength(3);
});
test("reading never resolves a decision; updates require the original owner and project", async () => {
  const { service } = await fixture();
  const item = await service.publish(
    "one",
    "One",
    { title: "Question", body: "", pending: true },
    "project",
  );
  await service.mutate((next) =>
    next.items.forEach((item) => {
      item.read = true;
    }),
  );
  expect(service.snapshot().items[0]?.pending).toBe(true);
  await expect(
    service.update("two", item.id, { pending: false }, "project"),
  ).rejects.toThrow("unavailable");
  await expect(
    service.update("one", item.id, { pending: false }, "other"),
  ).rejects.toThrow("unavailable");
  await service.update("one", item.id, { pending: false }, "project");
  item.title = "Plugin mutation must not change stored data";
  expect(service.snapshot().items[0]?.title).toBe("Question");
  expect(service.snapshot().items[0]).toMatchObject({
    pending: false,
    read: true,
  });
});
test("rejects malformed text/targets and supports settings while preserving history", async () => {
  const { service } = await fixture();
  await expect(
    service.publish("one", "One", { title: " ", body: "" }),
  ).rejects.toThrow();
  await expect(
    service.publish("one", "One", {
      title: "Test",
      body: "",
      target: { type: "conversation", sessionId: "invalid" },
    }),
  ).rejects.toThrow();
  await service.publish("one", "One", { title: "Done", body: "" });
  await service.mutate((next) => {
    next.preferences.doNotDisturb = true;
    next.preferences.mutedSources = ["one"];
  });
  expect(service.snapshot().items).toHaveLength(1);
});
test("current conversation is quiet, background uses OS only, DND and muted sources retain history", async () => {
  const { service } = await fixture();
  const sessionId = "00000000-0000-4000-8000-000000000001";
  const item = await service.publish(
    "one",
    "One",
    { title: "Done", body: "", target: { type: "conversation", sessionId } },
    "project",
  );
  const preferences = service.snapshot().preferences;
  expect(
    notificationDelivery(item, preferences, {
      focused: true,
      projectId: "project",
      sessionId,
    }),
  ).toBe("none");
  expect(
    notificationDelivery(item, preferences, {
      focused: true,
      projectId: "other",
    }),
  ).toBe("banner");
  expect(notificationDelivery(item, preferences, { focused: false })).toBe(
    "desktop",
  );
  expect(
    notificationDelivery(
      item,
      { ...preferences, doNotDisturb: true },
      { focused: false },
    ),
  ).toBe("none");
  expect(
    notificationDelivery(
      item,
      { ...preferences, mutedSources: ["one"] },
      { focused: true },
    ),
  ).toBe("none");
  expect(service.snapshot().items).toHaveLength(1);
});
