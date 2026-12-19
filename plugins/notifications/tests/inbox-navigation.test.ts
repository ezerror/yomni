import { randomUUID } from "node:crypto";
import { mkdtemp, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import type { PluginContext, ToolContext } from "@yomni/contracts/plugin";
import type { NotificationNavigation } from "@yomni/contracts/notifications-entry";
import { inboxUi } from "../src/inbox-ui";
import { NotificationsOwner } from "../src/owner";
import { bindPresenter, presenterClient } from "../ui/presenter-client";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture() {
  const storagePath = await mkdtemp(join(tmpdir(), "yomni-inbox-open-"));
  cleanups.push(async () => {
    await unlink(join(storagePath, "notifications.json"));
    await rmdir(storagePath);
  });
  const lifetime = new AbortController();
  const items = [{ id: "source" }, { id: "destination" }];
  const host = {
    storagePath,
    catalog: { list: () => [] },
    services: { projects: { call: async () => ({ items }) } },
    lifetime: { defer: (close: () => Promise<void>) => cleanups.push(close) },
    signal: lifetime.signal,
  } as unknown as PluginContext;
  const owner = new NotificationsOwner(host);
  const inbox = inboxUi(owner, host);
  const target = { type: "conversation" as const, sessionId: randomUUID() };
  const item = await owner.service.publish(
    "example.chat", "Chat", { title: "Reply", body: "Done", target }, "destination",
  );
  const events: NotificationNavigation[] = [];
  owner.onNavigate((event) => events.push(event));
  const view = { clientId: "active", projectId: "source", focused: true, visible: true };
  owner.presentations.context(view);
  owner.presentations.context({ ...view, clientId: "other", focused: false });
  const click = (overrides: object = {}) => inbox.act!(
    {
      id: "open",
      value: JSON.stringify({
        id: item.id, version: item.version ?? 1, clientId: view.clientId, ...overrides,
      }),
    },
    { signal: new AbortController().signal } as ToolContext,
    { projectId: "source", sessionId: "", locale: "en" },
  );
  const read = () => owner.service.snapshot().items.find(({ id }) => id === item.id)?.read;
  return { click, events, items, target, owner, lifetime, read, view };
}

test("opens only the stored target in the originating window and marks it read", async () => {
  const { click, events, target, read } = await fixture();
  expect(read()).toBe(false);
  await click();
  expect(events).toEqual([{ clientId: "active", projectId: "destination", target }]);
  expect(read()).toBe(true);
});

test("rejects missing or stale destinations and other windows without consuming the notice", async () => {
  const { click, events, items, owner, view, read } = await fixture();
  for (const input of [
    { clientId: undefined }, { clientId: "other" }, { clientId: "gone" },
    { version: 50 }, { sessionId: randomUUID() }, { value: "override" },
  ]) await expect(click(input)).rejects.toThrow();
  owner.presentations.context({ ...view, visible: false });
  await expect(click()).rejects.toThrow();
  owner.presentations.context({ ...view, projectId: "another" });
  await expect(click()).rejects.toThrow();
  owner.presentations.context(view);
  items.pop();
  await expect(click()).rejects.toThrow();
  expect(events).toEqual([]);
  expect(read()).toBe(false);
});

test("rechecks the version in the write queue and cancels an old account's click", async () => {
  const { click, events, owner, lifetime, read } = await fixture();
  const queued = owner.service.mutate((next) => { next.items[0]!.version = 2; });
  await expect(click()).rejects.toThrow();
  await queued;
  lifetime.abort();
  await expect(click({ version: 2 })).rejects.toThrow();
  expect(events).toEqual([]);
  expect(read()).toBe(false);
});

test("presenter addresses stay local and late cleanup cannot unregister a replacement", () => {
  const a = {} as Document;
  const b = {} as Document;
  const stop = bindPresenter(a, "first");
  const end = bindPresenter(a, "current");
  bindPresenter(b, "other");
  stop();
  expect(presenterClient(a)).toBe("current");
  expect(presenterClient(b)).toBe("other");
  end();
  expect(presenterClient(a)).toBeUndefined();
});
