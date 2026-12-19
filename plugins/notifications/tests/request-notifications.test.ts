import { afterEach, expect, test } from "vitest";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { PluginContext, ServiceHandle } from "@yomni/contracts/plugin";
import type { NotificationRequestItem } from "@yomni/contracts/notifications-entry";
import { NOTIFICATION_REQUESTS } from "@yomni/contracts/notifications-entry";
import { NotificationStore } from "../src/notification-store";
import { NotificationService } from "../src/notification-service";
import { RequestNotifications } from "../src/request-notifications";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
test("replayed empty source snapshots never publish or write, even between queued changes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "inbox-refresh-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "notifications.json");
  const store = new NotificationStore(file);
  await store.initialize();
  const service = new NotificationService(store);
  cleanups.push(() => service.close());
  const revisions: number[] = [];
  service.subscribe((value) => revisions.push(value.revision));
  const reconcile = () => service.settle("provider", "absent");
  await Promise.all([reconcile(), reconcile(), reconcile()]);
  expect(revisions).toEqual([]);
  await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });

  const setSound = (sound: boolean) => service.mutate((next) => {
    next.preferences.sound = sound;
  });
  await Promise.all([setSound(true), setSound(true), reconcile(), setSound(false)]);
  expect(revisions).toEqual([1, 2]);
  expect(service.snapshot().preferences.sound).toBe(false);
});

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "inbox-requests-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const store = new NotificationStore(join(directory, "notifications.json"));
  await store.initialize();
  const service = new NotificationService(store);
  const sessionId = "00000000-0000-4000-8000-000000000001";
  let items: NotificationRequestItem[] = [
    {
      projectId: "project",
      sessionId,
      input: {
        key: "approval:one",
        title: "Write the report",
        body: "Review the output",
        kind: "approval",
        pending: true,
        target: { type: "conversation", sessionId },
        request: { id: "one", runId: "run" },
      },
    },
  ];
  let generation = 1,
    available = true,
    fail = false,
    responses = 0;
  let responseGate: Promise<void> | undefined;
  const readers = new Set<() => void>();
  const changed = () => {
    for (const listener of [...readers]) listener();
  };
  const handle = {
    apiVersion: 1,
    async call(
      method: string,
      input: unknown,
      scope: { sessionId?: string; projectId?: string },
    ) {
      if (fail) throw new Error("Source temporarily offline");
      if (method === "list") return structuredClone(items);
      expect(scope).toMatchObject({ sessionId, projectId: "project" });
      expect(input).toMatchObject({ id: "one", runId: "run" });
      responses++;
      await responseGate;
      items = [];
      changed();
    },
    subscribe(_event: string, scope: { signal: AbortSignal }) {
      let stopped = false;
      let wake: (() => void) | undefined;
      const notify = () => wake?.();
      readers.add(notify);
      scope.signal.addEventListener("abort", notify);
      return {
        async next() {
          if (!stopped && !scope.signal.aborted)
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
          return { done: stopped || scope.signal.aborted, value: {} };
        },
        async return() {
          stopped = true;
          wake?.();
          readers.delete(notify);
          scope.signal.removeEventListener("abort", notify);
          return { done: true, value: undefined };
        },
        [Symbol.asyncIterator]() {
          return this;
        },
      };
    },
  } as unknown as ServiceHandle;
  const host = {
    pluginId: "notifications",
    signal: new AbortController().signal,
    catalog: {
      list: () => [
        { manifest: { id: "notifications" }, enabled: true, available: true },
        {
          manifest: {
            id: "example.source",
            name: "Source",
            provides: { "example.source.requests": NOTIFICATION_REQUESTS },
          },
          enabled: available,
          available,
          generation,
        },
      ],
    },
    selectService: async () => handle,
  } as unknown as PluginContext;
  const create = () => {
    const requests = new RequestNotifications(host, service);
    cleanups.push(() => requests.close());
    requests.refresh();
    return requests;
  };
  const requests = create();
  await expect.poll(() => service.snapshot().items.length).toBe(1);
  return {
    service,
    requests,
    create,
    changed,
    setFail: (value: boolean) => {
      fail = value;
    },
    remove: () => {
      items = [];
      changed();
    },
    disable: () => {
      available = false;
      generation++;
      requests.refresh();
    },
    gate: (value: Promise<void>) => {
      responseGate = value;
    },
    responses: () => responses,
  };
}

test("routes the bound response once, and reading does not complete a request", async () => {
  const f = await fixture();
  const item = f.service.snapshot().items[0]!;
  await f.service.markConversationRead(
    "project",
    item.target!.type === "conversation" ? item.target!.sessionId : "",
  );
  expect(f.service.snapshot().items[0]).toMatchObject({
    read: true,
    pending: true,
  });
  let release!: () => void;
  f.gate(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  const response = f.requests.respond(
    item.id,
    item.version!,
    true,
    new AbortController().signal,
  );
  await expect(
    f.requests.respond(
      item.id,
      item.version!,
      false,
      new AbortController().signal,
    ),
  ).rejects.toThrow("already being processed");
  release();
  await response;
  expect(f.responses()).toBe(1);
  expect(f.service.snapshot().items[0]).toMatchObject({
    pending: false,
    resolution: "resolved",
  });
  await expect(
    f.requests.respond(
      item.id,
      item.version!,
      true,
      new AbortController().signal,
    ),
  ).rejects.toThrow("ended");
});
test("re-enabling notifications recovers a still-live request using the existing record", async () => {
  const f = await fixture();
  const item = f.service.snapshot().items[0]!;
  await f.requests.close();
  await f.service.mutate((state) => {
    state.items[0]!.pending = false;
  });
  const reloaded = f.create();
  await expect.poll(() => f.service.snapshot().items[0]?.pending).toBe(true);
  expect(f.service.snapshot().items).toHaveLength(1);
  expect(f.service.snapshot().items[0]?.id).toBe(item.id);
  expect(f.service.snapshot().items[0]?.resolvedAt).toBeUndefined();
  f.remove();
  await expect.poll(() => f.service.snapshot().items[0]?.pending).toBe(false);
  await reloaded.close();
});
test("a failed refresh retains the request; disabling its source expires it", async () => {
  const f = await fixture();
  f.setFail(true);
  await expect(f.requests.recheck()).rejects.toThrow("offline");
  expect(f.service.snapshot().items[0]?.pending).toBe(true);
  f.disable();
  await expect
    .poll(() => f.service.snapshot().items[0]?.resolution)
    .toBe("expired");
});
