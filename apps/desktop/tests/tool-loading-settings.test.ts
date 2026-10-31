import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { ToolExecutor, ToolRegistry } from "@anypal/agent-host";
import { PluginConfigStore } from "../src/main/plugins/plugin-config-store";
import { ToolSettingsService } from "../src/main/tools/tool-settings-service";
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "pal-tool-loading-"));
  roots.push(root);
  const file = join(root, "config.yml");
  const config = new PluginConfigStore(file, () => {
    throw new Error("No plugin configuration needed");
  });
  const registry = new ToolRegistry();
  const ids = Array.from({ length: 40 }, (_, index) => `tool_${index}`);
  for (const id of ids)
    registry.register("fixture", {
      definition: {
        id,
        title: id,
        description: id,
        inputSchema: {},
        requiredPermissions: [],
      },
      execute: async () => "ok",
    });
  const settings = new ToolSettingsService(registry, config);
  await settings.initialize();
  return { file, config, registry, settings, ids };
}
it("reads legacy enablement as off/on-demand without selecting residents", async () => {
  const { file, settings, registry } = await fixture();
  await writeFile(
    file,
    "version: 1\nprofiles:\n  default:\n    tools:\n      tool_0: { enabled: false }\n      tool_1: { enabled: true }\n",
  );
  const snapshot = await settings.settings();
  expect(snapshot.tools.slice(0, 3).map((tool) => tool.loadingMode)).toEqual([
    "off",
    "on-demand",
    "on-demand",
  ]);
  expect(snapshot.residentCount).toBe(0);
  expect(
    new ToolExecutor(registry, async () => true)
      .definitions()
      .map((tool) => tool.id),
  ).not.toContain("tool_0");
  await settings.setLoadingMode(["tool_0"], "resident");
  expect((await settings.settings()).tools[0]?.loadingMode).toBe("resident");
  await settings.setEnabled(["tool_0"], false, false);
  expect((await settings.settings()).tools[0]?.loadingMode).toBe("off");
});
it("atomically rejects the 33rd resident tool and allows replacing one", async () => {
  const { settings, file, ids } = await fixture();
  await settings.setLoadingMode(ids.slice(0, 32), "resident");
  const before = await readFile(file, "utf8");
  await expect(settings.setLoadingMode([ids[32]!], "resident")).rejects.toThrow(
    "TOOL_RESIDENT_LIMIT",
  );
  expect(await readFile(file, "utf8")).toBe(before);
  await settings.setLoadingMode([ids[0]!], "on-demand");
  await settings.setLoadingMode([ids[32]!], "resident");
  expect((await settings.settings()).residentCount).toBe(32);
});
it("inherits modes across projects and isolated conversations, and clears an override", async () => {
  const { settings } = await fixture();
  await settings.setLoadingMode(["tool_0"], "resident");
  await settings.setLoadingMode(["tool_0"], "off", { projectId: "project" });
  expect(
    (await settings.settings({ projectId: "project" })).tools[0],
  ).toMatchObject({
    loadingMode: "off",
    loadingOverride: "off",
    source: "project",
  });
  expect(
    (await settings.settings({ projectId: "other" })).tools[0]?.loadingMode,
  ).toBe("resident");
  await settings.setLoadingMode(["tool_0"], null, { projectId: "project" });
  expect(
    (await settings.settings({ projectId: "project" })).tools[0],
  ).toMatchObject({
    loadingMode: "resident",
    loadingOverride: null,
    source: "global",
  });
  await settings.setLoadingMode(["tool_0"], "off", {
    projectId: "independent",
    sessionId: "a",
  });
  expect(
    (await settings.settings({ projectId: "independent", sessionId: "b" }))
      .tools[0]?.loadingMode,
  ).toBe("resident");
  expect(
    (await settings.settings({ projectId: "independent", sessionId: "a" }))
      .tools[0]?.loadingMode,
  ).toBe("off");
});
it("checks inherited resident totals and serializes competing batches", async () => {
  const { settings, ids } = await fixture();
  await settings.setLoadingMode(ids.slice(0, 32), "resident", {
    projectId: "project",
  });
  await expect(settings.setLoadingMode([ids[32]!], "resident")).rejects.toThrow(
    "TOOL_RESIDENT_LIMIT",
  );
  expect((await settings.settings()).residentCount).toBe(0);
  const results = await Promise.allSettled([
    settings.setLoadingMode(ids.slice(0, 32), "resident"),
    settings.setLoadingMode(ids.slice(32), "resident"),
  ]);
  expect(
    results.filter((result) => result.status === "fulfilled"),
  ).toHaveLength(1);
  expect((await settings.settings()).residentCount).toBe(32);
});

it("lets an oversized hand-edited configuration recover without permitting further growth", async () => {
  const { file, settings, ids } = await fixture();
  await writeFile(
    file,
    JSON.stringify({
      version: 1,
      profiles: {
        default: {
          tools: Object.fromEntries(
            ids.map((id) => [id, { loadingMode: "resident" }]),
          ),
        },
      },
    }),
  );
  expect((await settings.settings()).residentCount).toBe(40);
  await settings.setLoadingMode([ids[0]!], "on-demand");
  expect((await settings.settings()).residentCount).toBe(39);
  await expect(settings.setLoadingMode([ids[0]!], "resident")).rejects.toThrow(
    "TOOL_RESIDENT_LIMIT",
  );
});
