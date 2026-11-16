import { mkdtemp, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { PluginContext } from "@yomni/contracts";
import { PluginService } from "../src/main/plugins/plugin-service";
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "yomni-config-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  let context!: PluginContext;
  const source = {
    manifest: {
      id: "test.settings",
      name: "Settings",
      version: "1.0.0",
      apiVersion: 1 as const,
      main: "embedded",
      permissions: [],
      declarations: {},
      config: {
        count: { type: "number" as const, title: "Count", default: 1 },
      },
    },
    load: async () => ({
      activate: async (host: PluginContext) => {
        context = host;
        return {};
      },
    }),
  };
  const file = join(root, "plugins.json"),
    storage = join(root, "storage");
  const create = async () => {
    const service = new PluginService(file, storage, [source]);
    cleanups.push(() => service.close());
    await service.initialize();
    return service;
  };
  const service = await create();
  await service.setEnabled("test.settings", true);
  return { root, service, context: () => context, reopen: create };
}
it("shares one application configuration between ordinary plugin calls and catalog reads", async () => {
  const f = await fixture(),
    snapshot = await f.service.config.fresh("test.settings");
  await f.service.updateConfig({
    id: "test.settings",
    revision: snapshot.revision,
    overrides: { count: 4 },
  });
  const values = await Promise.all([
    f.context().config!.read(),
    f.service.config.fresh("test.settings"),
  ]);
  expect(values.every((value) => value.values.count === 4)).toBe(true);
  expect(
    (await f.service.readCatalog("", "session-a")).plugins[0]?.effectiveEnabled,
  ).toBe(true);
  expect(
    (await f.service.readCatalog("", "session-b")).plugins[0]?.effectiveEnabled,
  ).toBe(true);
});
it("persists explicit parameters without creating project or session configuration folders", async () => {
  const f = await fixture(),
    config = await f.service.config.fresh("test.settings");
  await f.service.updateConfig({
    id: "test.settings",
    revision: config.revision,
    overrides: { count: 9 },
  });
  await f.service.close();
  const reopened = await f.reopen();
  expect((await reopened.config.fresh("test.settings")).values.count).toBe(9);
  expect(await readdir(f.root)).not.toContain("configuration");
});
it("does not publish a new UI invalidation for unchanged catalog reads", async () => {
  const f = await fixture();
  let notices = 0;
  const off = f.service.onUiChanged(() => notices++);
  await f.service.listFresh("");
  await f.service.listFresh("");
  off();
  expect(notices).toBe(0);
});
it("detects stale parameter edits and keeps plugin enablement when overrides reset", async () => {
  const f = await fixture(),
    config = await f.service.config.fresh("test.settings");
  await f.service.updateConfig({
    id: "test.settings",
    revision: config.revision,
    overrides: { count: 3 },
  });
  await expect(
    f.service.updateConfig({
      id: "test.settings",
      revision: config.revision,
      overrides: { count: 4 },
    }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await f.service.setEnabled("test.settings", false);
  const current = await f.service.config.fresh("test.settings");
  await f.service.updateConfig({
    id: "test.settings",
    revision: current.revision,
    overrides: {},
  });
  expect(f.service.list(null).plugins[0]?.enabled).toBe(false);
  expect((await f.service.config.fresh("test.settings")).values.count).toBe(1);
});
