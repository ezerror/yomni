import { afterEach, expect, test, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotificationStore } from "../src/notification-store";
import { NotificationService } from "../src/notification-service";
import { notificationDelivery } from "../src/notification-policy";
import { inboxItems } from "../ui/inbox-model";

const directories: string[] = [];

test("snoozes one item at a time, rejects a stale window, and resumes early after reopening the store", async () => {
  const { service, file } = await fixture();
  const target = {
    type: "conversation" as const,
    sessionId: "00000000-0000-4000-8000-000000000001",
  };
  const request = await service.publish("one", "One", {
    title: "First",
    body: "",
    pending: true,
    key: "request-a",
    request: { id: "a", runId: "run" },
    target,
  });
  const competing = await Promise.allSettled([
    service.setSnooze(request.id, 1, "1h"),
    service.setSnooze(request.id, 1, "1d"),
  ]);
  expect(competing.map(({ status }) => status)).toEqual([
    "fulfilled",
    "rejected",
  ]);
  const independent = await service.publish("one", "One", {
    title: "Second",
    body: "",
    pending: true,
    key: "request-b",
    request: { id: "b", runId: "run" },
    target,
  });
  await expect(service.setSnooze(request.id, 1)).rejects.toThrow("changed");
  expect(
    inboxItems(service.snapshot().items, "now").map(({ id }) => id),
  ).toEqual([independent.id]);
  await service.close();

  const store = new NotificationStore(file);
  await store.initialize();
  const reopened = new NotificationService(store);
  const snoozed = inboxItems(reopened.snapshot().items, "later");
  expect(snoozed).toMatchObject([
    { id: request.id, version: 2, snoozedUntil: expect.any(String) },
  ]);
  await reopened.setSnooze(request.id, 2);
  expect(inboxItems(reopened.snapshot().items, "later")).toEqual([]);
  expect(
    inboxItems(reopened.snapshot().items, "now").map(({ id }) => id),
  ).toContain(request.id);
  await reopened.close();
});

test("after reopening it resumes simultaneous deadlines once and leaves resolved or read notices in history", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date("2026-11-30T00:00:00.000Z"));
  try {
    const { service, file } = await fixture();
    const expired = await service.publish("one", "One", {
      title: "Expires",
      body: "",
      pending: true,
      request: { id: "expire", runId: "run" },
    });
    const pending = await service.publish("one", "One", {
      title: "Stays pending",
      body: "",
      pending: true,
      request: { id: "keep", runId: "run" },
    });
    const unread = await service.publish("one", "One", {
      title: "Unread",
      body: "",
      kind: "result",
    });
    const read = await service.publish("one", "One", {
      title: "Already read",
      body: "",
      kind: "result",
    });
    await Promise.all(
      [expired, pending, unread, read].map(({ id }) =>
        service.setSnooze(id, 1, "30m"),
      ),
    );
    await service.mutate((next) => {
      next.items.find((item) => item.id === read.id)!.read = true;
    });
    await service.close();

    vi.setSystemTime(new Date("2026-11-30T00:30:01.000Z"));
    const store = new NotificationStore(file);
    await store.initialize();
    const reopened = new NotificationService(store);
    const observed = [[], []] as string[][][];
    let finish!: () => void;
    const resumed = new Promise<void>((resolve) => {
      finish = resolve;
    });
    for (const window of observed)
      reopened.subscribe((snapshot) => {
        const attention = inboxItems(snapshot.items, "now").map(({ id }) => id);
        window.push(attention);
        if (attention.includes(unread.id)) finish();
      });
    const recheck = vi.fn(async () => {
      await reopened.mutate((next) => {
        const item = next.items.find((notice) => notice.id === expired.id)!;
        item.pending = false;
        item.resolution = "expired";
      });
    });
    reopened.startSnoozeExpiry(recheck);
    await vi.advanceTimersByTimeAsync(1);
    await resumed;
    expect(recheck).toHaveBeenCalledOnce();
    expect(observed[0]).toEqual([[], [pending.id, unread.id]]);
    expect(observed[1]).toEqual(observed[0]);
    expect(
      inboxItems(reopened.snapshot().items, "history").map(({ id }) => id),
    ).toEqual(expect.arrayContaining([expired.id, read.id]));
    expect(inboxItems(reopened.snapshot().items, "later")).toEqual([]);
    await reopened.close();
  } finally {
    vi.useRealTimers();
  }
});
test("opening a conversation reads only its notifications without resolving pending requests", async () => {
  const { service, file } = await fixture();
  const sessionId = "00000000-0000-4000-8000-000000000001";
  const completed = await service.publish(
    "one",
    "One",
    { title: "Done", body: "", target: { type: "conversation", sessionId } },
    "project",
  );
  const pending = await service.publish(
    "one",
    "One",
    {
      title: "Confirm",
      body: "",
      pending: true,
      target: { type: "conversation", sessionId },
    },
    "project",
  );
  const other = await service.publish(
    "one",
    "One",
    {
      title: "Other",
      body: "",
      target: {
        type: "conversation",
        sessionId: "00000000-0000-4000-8000-000000000002",
      },
    },
    "project",
  );
  const otherProject = await service.publish(
    "one",
    "One",
    {
      title: "Other project",
      body: "",
      target: { type: "conversation", sessionId },
    },
    "another",
  );
  await service.markConversationRead("project", sessionId);
  const items = service.snapshot().items;
  expect(items.find((item) => item.id === completed.id)?.read).toBe(true);
  expect(items.find((item) => item.id === pending.id)).toMatchObject({
    read: true,
    pending: true,
  });
  expect(items.find((item) => item.id === other.id)?.read).toBe(false);
  expect(items.find((item) => item.id === otherProject.id)?.read).toBe(false);
  const reloaded = new NotificationStore(file);
  await reloaded.initialize();
  expect(
    reloaded.snapshot().items.find((item) => item.id === completed.id)?.read,
  ).toBe(true);
});
afterEach(async () => {
  for (const dir of directories.splice(0))
    await rm(dir, { recursive: true, force: true });
});
async function fixture() {
  const directory = await mkdtemp(
    join(tmpdir(), "yomni-system-notifications-"),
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
  expect(service.snapshot().items[0]?.resolvedAt).toBeUndefined();
  await expect(
    service.update("two", item.id, { pending: false }, "project"),
  ).rejects.toThrow("unavailable");
  await expect(
    service.update("one", item.id, { pending: false }, "other"),
  ).rejects.toThrow("unavailable");
  await service.update("one", item.id, { pending: false }, "project");
  expect(service.snapshot().items[0]?.resolvedAt).toEqual(expect.any(String));
  item.title = "Plugin mutation must not change stored data";
  expect(service.snapshot().items[0]?.title).toBe("Question");
  expect(service.snapshot().items[0]).toMatchObject({
    pending: false,
    read: true,
  });
  await service.update("one", item.id, { pending: true }, "project");
  expect(service.snapshot().items[0]?.resolvedAt).toBeUndefined();
});
test("a request already visible in the current conversation stays actionable without an unread badge", async () => {
  const { service } = await fixture();
  service.isViewed = () => true;
  const item = await service.publish(
    "one",
    "One",
    { title: "Question", body: "", pending: true },
    "project",
  );
  expect(item).toMatchObject({ read: true, pending: true });
  await service.update("one", item.id, { pending: false }, "project");
  expect(service.snapshot().items[0]).toMatchObject({
    read: true,
    pending: false,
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
  ).toBe("desktop");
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

test("pending questions use OS notifications even in the focused conversation, and desktop opt-out suppresses all popups", async () => {
  const { service } = await fixture();
  const sessionId = "00000000-0000-4000-8000-000000000001";
  const item = await service.publish(
    "one",
    "One",
    {
      title: "Question",
      body: "",
      pending: true,
      target: { type: "conversation", sessionId },
    },
    "project",
  );
  const preferences = service.snapshot().preferences;
  const context = { focused: true, projectId: "project", sessionId };
  expect(notificationDelivery(item, preferences, context)).toBe("desktop");
  for (const focused of [true, false]) {
    expect(
      notificationDelivery(
        item,
        { ...preferences, desktop: false },
        { ...context, focused },
      ),
    ).toBe("none");
  }
  expect(
    notificationDelivery(item, { ...preferences, doNotDisturb: true }, context),
  ).toBe("none");
  expect(
    notificationDelivery(
      item,
      { ...preferences, mutedSources: ["one"] },
      context,
    ),
  ).toBe("none");
});

test("interactive actions are owner/project bound, validate values, reject duplicate execution and expire", async () => {
  const { service } = await fixture();
  const input = {
    title: "Choose",
    body: "",
    pending: true,
    interaction: {
      options: [{ id: "one", label: "One" }],
      input: { label: "Extra", maxLength: 20 },
      actions: [{ id: "answer", label: "Answer" }],
    },
  };
  const notice = await service.publish("one", "One", input, "project");
  let count = 0;
  let finish!: () => void;
  const release = service.onAction(
    "one",
    "answer",
    async (values) => {
      count++;
      expect(values.selected).toEqual(["one"]);
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      await service.update("one", notice.id, { pending: false }, "project");
    },
    "project",
  );
  const other = await service.publish("two", "Two", input, "project");
  await expect(
    service.action(other.id, "answer", { selected: ["one"], text: "" }),
  ).rejects.toThrow("Enable");
  await expect(
    service.action(notice.id, "answer", { selected: ["missing"], text: "" }),
  ).rejects.toThrow("Invalid");
  const first = service.action(notice.id, "answer", {
    selected: ["one"],
    text: "",
  });
  await expect(
    service.action(notice.id, "answer", { selected: ["one"], text: "" }),
  ).rejects.toThrow("already being processed");
  finish();
  await first;
  expect(count).toBe(1);
  await expect(
    service.action(notice.id, "answer", { selected: ["one"], text: "" }),
  ).rejects.toThrow("has ended");
  release();
  const fresh = await service.publish("one", "One", input, "project");
  await expect(
    service.action(fresh.id, "answer", { selected: ["one"], text: "" }),
  ).rejects.toThrow("Enable");
});

test("quiet hours expire and muted event types stay in the inbox", async () => {
  const { service } = await fixture();
  const item = await service.publish("worker","Worker",{title:"Ready",body:"",kind:"result"});
  const prefs = { ...service.snapshot().preferences, doNotDisturb:true };
  const view = {focused:false};
  expect(notificationDelivery(item,{...prefs,quietUntil:Date.now()+60_000},view)).toBe("none");
  const resumed = {...prefs, quietUntil:Date.now()-1};
  expect(notificationDelivery(item,resumed,view)).toBe("desktop");
  expect(notificationDelivery(item,{...resumed,mutedKinds:["result"]},view)).toBe("none");
  expect(notificationDelivery(item,{...resumed,mutedKinds:["approval"]},view)).toBe("desktop");
  expect(service.snapshot().items).toHaveLength(1);
});
