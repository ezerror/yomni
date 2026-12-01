import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import { readPluginManifest } from "@yomni/plugin-host/testing";
import type { PluginContext } from "@yomni/contracts/plugin";
import {
  StorageUsageClient,
  STORAGE_USAGE_CONTRACT,
} from "@yomni/plugin-sdk/storage-usage";
import {
  measureNativeStorage,
  storageSource,
} from "../src/main/platform/storage-source";
const cleanups: (() => Promise<void>)[] = [],
  require = createRequire(import.meta.url);
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
async function directory() {
  const root = await mkdtemp(join(tmpdir(), "yomni-storage-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  return root;
}
async function put(root: string, path: string, bytes: number) {
  const target = join(root, path);
  await mkdir(join(target, ".."), { recursive: true });
  await writeFile(target, Buffer.alloc(bytes));
}
it("counts each native/plugin file once without business-directory classification or following directory links", async () => {
  const root = await directory();
  for (const [path, bytes] of [
    ["data/conversations/conversations/a.json", 3],
    ["data/conversations/attachments/a/data", 5],
    ["data/plugins/storage/example.plugin/x", 7],
    ["workspaces/worktrees/a/x", 11],
    ["workspaces/task-worktrees/a/x", 13],
    ["workspaces/default/x", 17],
    ["runtime/electron/Local Storage/x", 19],
    ["cache/x", 23],
    ["logs/x", 29],
    ["data/settings/x", 31],
  ] as const)
    await put(root, path, bytes);
  await symlink(
    join(root, "data"),
    join(root, "linked"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const result = await measureNativeStorage(
    root,
    join(root, "data/plugins/storage"),
    new AbortController().signal,
  );
  expect(result.totalBytes).toBe(158);
  expect(result.buckets).toEqual(
    expect.arrayContaining([
      {
        kind: "plugin",
        id: "example.plugin",
        owner: "example.plugin",
        bytes: 7,
      },
      { kind: "native", id: "application", bytes: 80 },
      { kind: "native", id: "electron", bytes: 19 },
      { kind: "native", id: "cache", bytes: 23 },
      { kind: "native", id: "logs", bytes: 29 },
    ]),
  );
});
it("runs the packaged storage owner through public read/refresh/events and preserves its last measurement on a scan failure", async () => {
  const root = await directory();
  await put(root, "cache/a", 2);
  await put(root, "data/plugins/storage/example.plugin/value", 5);
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (id) => join(root, "owner-state", id),
  );
  cleanups.push(() => runtime.close());
  runtime.add(
    storageSource({
      measure: (signal) =>
        measureNativeStorage(root, join(root, "data/plugins/storage"), signal),
    }),
  );
  const path = fileURLToPath(
      new URL("../../../plugins/storage-usage", import.meta.url),
    ),
    entry = join(path, "dist/index.cjs");
  delete require.cache[entry];
  runtime.add({
    manifest: readPluginManifest(path),
    load: async () => {
      delete require.cache[entry];
      return require(entry);
    },
  });
  let consumer!: PluginContext;
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.storage-client",
      name: "Storage client",
      version: "1.0.0",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.storage-usage.read"],
      consumes: { usage: { ...STORAGE_USAGE_CONTRACT, autoBind: true } },
      declarations: {},
    }),
    load: async () => ({
      activate: async (host) => {
        consumer = host;
        return {};
      },
    }),
  });
  await runtime.reconcile(
    new Set([
      "yomni.native-storage",
      "yomni.storage-usage",
      "example.storage-client",
    ]),
  );
  const storageEntry = runtime
    .list()
    .find((item) => item.manifest.id === "yomni.storage-usage");
  expect(storageEntry?.state, storageEntry?.error).toBe("active");
  expect(
    await consumer.services!.usage!.call("workspaceUsage", { projectId: "fixture" }),
  ).toEqual({ unavailable: true });
  const client = new StorageUsageClient(consumer.services!.usage!),
    events = client.changes();
  cleanups.push(async () => {
    await events.return?.();
  });
  const scanning = events.next();
  expect((await client.read()).status).toBe("scanning");
  expect((await scanning).value?.status).toBe("scanning");
  await vi.waitFor(async () =>
    expect((await client.read()).status).toBe("ready"),
  );
  expect((await client.read()).usage).toMatchObject({
    totalBytes: 7,
    categories: expect.arrayContaining([
      { category: "plugins", bytes: 5 },
      { category: "cache", bytes: 2 },
    ]),
  });
  await put(root, "cache/b", 3);
  await client.refresh();
  await vi.waitFor(async () =>
    expect((await client.read()).usage?.totalBytes).toBe(10),
  );
  await rm(root, { recursive: true, force: true });
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await client.refresh();
    await vi.waitFor(async () =>
      expect((await client.read()).status).toBe("error"),
    );
    expect((await client.read()).usage?.totalBytes).toBe(10);
  } finally {
    warning.mockRestore();
  }
});
