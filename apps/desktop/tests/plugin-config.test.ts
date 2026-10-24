import { it, expect, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginConfigStore } from "../src/main/plugins/plugin-config-store";
import { parsePluginManifest } from "../../../packages/plugin-host/src/manifest";

const directories: string[] = [];
async function temporary(prefix: string) {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  directories.push(directory);
  return directory;
}
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

const manifest = parsePluginManifest({
  apiVersion: 1,
  id: "test.config",
  name: "Settings",
  main: "index.cjs",
  version: "1",
  permissions: [],
  config: {
    greeting: {
      type: "string",
      default: "hello",
      title: "Greeting",
      required: true,
      maxLength: 20,
    },
    timeout: {
      type: "number",
      default: 30,
      title: "Timeout",
      minimum: 1,
      maximum: 60,
    },
  },
});
it("global-only plugins share writes across projects and ignore legacy project overrides", async () => {
  const file = join(await temporary("pal-global-config-"), "settings.json");
  let definition = manifest;
  const store = new PluginConfigStore(file, () => definition);
  await store.initialize();
  await store.update({
    id: manifest.id,
    projectId: "one",
    revision: 0,
    overrides: { greeting: "legacy" },
  });
  definition = { ...manifest, configScope: "global" };
  expect(store.read(manifest.id, "one").values.greeting).toBe("hello");
  await store.update({
    id: manifest.id,
    projectId: "one",
    revision: store.read(manifest.id, "one").revision,
    overrides: { greeting: "shared" },
  });
  expect(store.read(manifest.id, "two").values.greeting).toBe("shared");
  expect(store.read(manifest.id, null).values.greeting).toBe("shared");
});
it("persists explicit overrides, detects concurrent/global conflicts, and clears inheritance without copying globals", async () => {
  const file = join(await temporary("pal-config-"), "settings.json");
  const store = new PluginConfigStore(file, () => manifest);
  await store.initialize();
  await store.update({
    id: manifest.id,
    projectId: null,
    revision: 0,
    overrides: { greeting: "global" },
  });
  expect(store.read(manifest.id, "p")).toMatchObject({
    values: { greeting: "global" },
    overrides: {},
    sources: { greeting: "global" },
  });
  const inheritedRevision = store.read(manifest.id, "p").revision;
  const updates = await Promise.allSettled(
    ["first", "second"].map((greeting) =>
      store.update({
        id: manifest.id,
        projectId: "p",
        revision: inheritedRevision,
        overrides: { greeting },
      }),
    ),
  );
  expect(updates.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
  await expect(
    store.update({
      id: manifest.id,
      projectId: null,
      revision: 0,
      overrides: {},
    }),
  ).rejects.toMatchObject({
    code: "CONFLICT",
    source: "plugin-config",
    retryable: true,
  });
  await store.update({
    id: manifest.id,
    projectId: "p",
    revision: store.read(manifest.id, "p").revision,
    overrides: {},
  });
  const restored = new PluginConfigStore(file, () => manifest);
  await restored.initialize();
  await restored.fresh(manifest.id, "p");
  expect(restored.read(manifest.id, "p")).toMatchObject({
    revision: store.read(manifest.id, "p").revision,
    values: { greeting: "global", timeout: 30 },
    overrides: {},
  });
  for (const overrides of [
    { timeout: 100 },
    { greeting: "" },
    { other: true },
  ]) {
    await expect(
      store.update({
        id: manifest.id,
        projectId: null,
        revision: restored.read(manifest.id, "p").revision,
        overrides,
      }),
    ).rejects.toThrow();
  }
  expect(store.read(manifest.id, "p").revision).toBe(
    restored.read(manifest.id, "p").revision,
  );
  await store.forget({ projectId: "p" });
  expect(store.read(manifest.id, "p").overrides).toEqual({});
  await store.forget({ pluginId: manifest.id });
  expect(store.read(manifest.id, null)).toMatchObject({
    values: { greeting: "hello" },
  });
});
it("rejects secret fields and invalid defaults at manifest parsing", () => {
  expect(() =>
    parsePluginManifest({
      ...manifest,
      config: { token: { type: "secret", title: "Token", default: "" } },
    }),
  ).toThrow();
  expect(() =>
    parsePluginManifest({
      ...manifest,
      config: {
        engine: {
          type: "enum",
          title: "Engine",
          default: "wrong",
          options: ["bing"],
        },
      },
    }),
  ).toThrow();
});
