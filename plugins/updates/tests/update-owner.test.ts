import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import {
  PluginRuntime,
  parsePluginManifest,
  parsePluginPackage,
} from "@yomni/plugin-host";
import type { PluginContext } from "@yomni/contracts/plugin";
import {
  APP_UPDATE_QUERY_CONTRACT,
  APP_UPDATE_OPERATIONS_CONTRACT,
  type AppRelease,
} from "@yomni/contracts/updates";
import { PLATFORM_APPLICATION_CONTRACT } from "@yomni/contracts/platform-window";
import { applicationUpdatesClient } from "@yomni/plugin-sdk/updates";
import pkg from "../package.json";
import declaration from "../yomni-manifest.json";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.unstubAllGlobals();
});

it("owns a checked download and its public task without projects, conversations or a runs provider", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-update-owner-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (owner) => join(root, owner),
  );
  cleanup.push(() => runtime.close());
  const bytes = new TextEncoder().encode("MZinstaller-fixture");
  const hash = createHash("sha256").update(bytes).digest("hex");
  const release: AppRelease = {
    format: 1,
    repository: "ezerror/yomni",
    channel: "stable",
    version: "0.2.0",
    publishedAt: "2026-11-01T00:00:00.000Z",
    notes: { zhCN: "更新说明" },
    capabilities: {},
    bundledPlugins: [],
    assets: [
      {
        platform: "win32-x64",
        filename: "Yomni-Setup-0.2.0-x64.exe",
        url: "https://github.com/ezerror/yomni/releases/download/v0.2.0/Yomni-Setup-0.2.0-x64.exe",
        bytes: bytes.length,
        sha256: hash,
      },
    ],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (url: unknown) =>
        new Response(
          String(url).endsWith("app-release-yomni.json")
            ? JSON.stringify(release)
            : bytes,
        ),
    ),
  );
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.native",
      name: "Native platform",
      apiVersion: 1,
      version: "1.0.0",
      main: "fixture",
      permissions: ["yomni.fs.read", "yomni.process.spawn"],
      declarations: {},
      provides: { "example.native.application": PLATFORM_APPLICATION_CONTRACT },
    }),
    load: async () => ({
      activate: async () => ({
        services: {
          "example.native.application": {
            ...PLATFORM_APPLICATION_CONTRACT,
            methods: {
              info: {
                requiredPermissions: ["yomni.fs.read"],
                call: async () => ({
                  platform: process.platform,
                  arch: process.arch,
                  version: "0.1.0",
                  packaged: false,
                  executable: process.execPath,
                  resourcesPath: root,
                }),
              },
              quit: {
                requiredPermissions: ["yomni.process.spawn"],
                call: async () => {},
              },
            },
          },
        },
      }),
    }),
  });
  const require = createRequire(import.meta.url);
  const entry = require.resolve("../dist/index.cjs");
  runtime.add({
    manifest: parsePluginPackage(pkg, declaration).manifest,
    load: async () => {
      delete require.cache[entry];
      return require(entry);
    },
  });
  let consumer!: PluginContext;
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.ui",
      name: "UI",
      apiVersion: 1,
      version: "1.0.0",
      main: "fixture",
      permissions: ["yomni.updates.read", "yomni.updates.manage"],
      declarations: {},
      consumes: {
        query: { ...APP_UPDATE_QUERY_CONTRACT, autoBind: true },
        operations: { ...APP_UPDATE_OPERATIONS_CONTRACT, autoBind: true },
      },
    }),
    load: async () => ({
      activate: async (context) => {
        consumer = context;
      },
    }),
  });
  await runtime.reconcile(
    new Set(["example.native", "yomni.updates", "example.ui"]),
  );
  expect(
    runtime.list().map(({ state }) => state),
    JSON.stringify(runtime.list().map(({ error }) => error)),
  ).toEqual(["active", "active", "active"]);
  const updates = applicationUpdatesClient({
    query: consumer.services!.query!,
    operations: consumer.services!.operations!,
  });
  const states: string[] = [];
  const stop = updates.onChanged((state) => states.push(state.phase));
  expect((await updates.snapshot()).currentVersion).toBe("0.1.0");
  expect((await updates.check()).phase).toBe("available");
  await updates.download();
  await expect.poll(async () => (await updates.snapshot()).phase).toBe("ready");
  const task = runtime.tasks
    .list()
    .find((item) => item.owner === "yomni.updates");
  expect(task).toMatchObject({
    scope: "plugin",
    status: "succeeded",
    progress: { completed: bytes.length, total: bytes.length },
  });
  expect(task!.binding).toEqual({});
  expect(
    await readFile(
      join(
        root,
        "yomni.updates",
        "downloads",
        `${hash}-Yomni-Setup-0.2.0-x64.exe`,
      ),
    ),
  ).toEqual(Buffer.from(bytes));
  expect(states).toContain("available");
  expect(states).toContain("ready");
  await expect(updates.install()).rejects.toThrow("installed Windows x64");
  stop();
});
