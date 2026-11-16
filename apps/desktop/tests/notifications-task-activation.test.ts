import { afterEach, expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join, relative, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { PluginRuntime } from "@yomni/plugin-host";
import {
  NotificationsClient,
  NOTIFICATIONS_QUERY,
} from "@yomni/plugin-sdk/notifications";
import { builtSource } from "../../../tools/test-fixtures/run-owner";
import {
  pluginPlatformSource,
  PLUGIN_PLATFORM_OWNER,
  type PluginPlatformPorts,
} from "../src/main/platform/plugin-platform-source";
const close: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const callback of close.splice(0).reverse()) await callback();
});

test("Notifications observes the real platform task catalog with only presentation read access", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-task-notification-"));
  const enabled = new Set([
    PLUGIN_PLATFORM_OWNER,
    "yomni.notifications",
    "example.ui",
    "example.worker",
  ]);
  const runtime = new PluginRuntime(
    [],
    (id) => enabled.has(id),
    async (id) => join(root, id),
  );
  close.push(async () => {
    await runtime.close();
    const path = relative(tmpdir(), root);
    if (!path || path.startsWith("..") || isAbsolute(path))
      throw Error("Unexpected test directory");
    await rm(root, { recursive: true, force: true });
  });
  let subscriptions = 0;
  const plugins = {
    taskSnapshots: () => runtime.tasks.list(),
    taskResult: (id: string) => runtime.tasks.result(id),
    cancelTask: (id: string) => runtime.tasks.cancel(id),
    dismissTask: (id: string) => runtime.tasks.dismiss(id),
  } as PluginPlatformPorts["plugins"];
  runtime.add(
    pluginPlatformSource({
      plugins,
      subscribeTasks: (callback) => {
        subscriptions++;
        const off = runtime.tasks.subscribe(callback);
        return () => {
          subscriptions--;
          off();
        };
      },
    }),
  );
  runtime.add(await builtSource("notifications"));
  runtime.add({
    manifest: {
      id: "example.ui",
      name: "Inbox",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.notifications.read"],
      declarations: {},
      consumes: { notifications: { ...NOTIFICATIONS_QUERY, autoBind: true } },
    },
    load: async () => ({ activate: async () => ({}) }),
  });
  runtime.add({
    manifest: {
      id: "example.worker",
      name: "Export",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: [],
      declarations: {},
    },
    load: async () => ({ activate: async () => ({}) }),
  });
  await runtime.reconcile(enabled);
  expect(
    runtime
      .list()
      .filter((entry) => entry.state !== "active")
      .map((entry) => entry.error),
  ).toEqual([]);
  await expect.poll(() => subscriptions).toBe(1);
  const notifications = new NotificationsClient({
    query: runtime.serviceHandle("example.ui", "notifications")!,
  });
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const id = runtime.startTask({
    owner: "example.worker",
    title: "Saved export",
    binding: {},
    scope: "plugin",
    signal: runtime.lifetime("example.worker").signal,
    presentation: { notify: "on-complete", locale: "en", ownerLabel: "Export" },
    run: async () => {
      await gate;
    },
  });
  await expect.poll(() => runtime.tasks.snapshot(id).status).toBe("running");
  finish();
  await runtime.tasks.result(id);
  await expect
    .poll(
      async () =>
        (await notifications.snapshot()).items.find(
          (item) => item.key === `task:${id}`,
        )?.title,
    )
    .toBe("Task completed");
  const entry = runtime
    .list()
    .find((entry) => entry.manifest.id === "yomni.notifications")!;
  expect(entry.manifest.permissions).toContain("yomni.plugins.presentation.read");
  expect(entry.manifest.permissions).not.toContain(
    "yomni.plugins.presentation.respond",
  );
});
