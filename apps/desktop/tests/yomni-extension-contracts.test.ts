import { readPluginManifest } from "./fixtures/plugin-package";
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";
import { expect, it } from "vitest";
import { access, readdir, readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import {
  HOST_CAPABILITIES,
  PLUGIN_UI_POSITIONS,
  legacyUiSlotId,
  hostCompatibilityIssues,
  FILE_COMMAND_DEFINITIONS,
  PROCESS_COMMAND_DEFINITIONS,
  CLIPBOARD_COMMAND_DEFINITIONS,
  CONNECTION_TASK_COMMAND_DEFINITIONS,
  PUBLIC_COMMAND_DEFINITIONS,
  FRONTEND_COMMAND_DEFINITIONS,
} from "@yomni/contracts";
import { parsePluginManifest } from "@yomni/plugin-host";
import { prepareBundledPlugins } from "../../../tools/bundled-plugins.mjs";
import { scanPluginDirectories } from "../src/main/plugins/plugin-directory";

it("keeps every current first-party extension declaration in Yomni with resolvable command references", async () => {
  const root = resolve("../../plugins");
  const entries = await readdir(root, { withFileTypes: true }).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const directories = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map(async (entry) => {
        const directory = join(root, entry.name);
        try {
          await access(join(directory, "package.json"));
          return directory;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
          throw error;
        }
      }),
  );
  const sourceManifests = directories.flatMap((directory) =>
    directory ? [parsePluginManifest(readPluginManifest(directory))] : [],
  );
  const manifests = sourceManifests.length
    ? sourceManifests
    : (
        await scanPluginDirectories([await prepareBundledPlugins()])
      ).sources.map((source) => source.manifest);
  expect(manifests.length).toBeGreaterThan(0);
  const destinations = new Set(
    manifests.flatMap((manifest) =>
      (manifest.declarations?.provides?.slots ?? []).map((slot) => slot.id),
    ),
  );
  for (const position of PLUGIN_UI_POSITIONS)
    expect(destinations.has(legacyUiSlotId(position)), position).toBe(true);
  for (const manifest of manifests) {
    expect(manifest.declarations?.provides?.ui ?? [], manifest.id).toEqual([]);
    for (const item of manifest.declarations?.consumes?.slots ?? []) {
      if (typeof item.content.renderer !== "string") continue;
      expect(item.content.renderer, manifest.id).toBe(item.id);
      expect("slot" in item.target && destinations.has(item.target.slot), item.id).toBe(true);
    }
  }
  const commands = new Set(
    [
      ...FILE_COMMAND_DEFINITIONS,
      ...PROCESS_COMMAND_DEFINITIONS,
      ...CLIPBOARD_COMMAND_DEFINITIONS,
      ...CONNECTION_TASK_COMMAND_DEFINITIONS,
      ...PUBLIC_COMMAND_DEFINITIONS,
      ...FRONTEND_COMMAND_DEFINITIONS,
      { id: "yomni.files.open" },
      { id: "yomni.files.add-to-chat" },
      { id: "yomni.files.save-as" },
      { id: "yomni.host.browser.open" },
      ...manifests.flatMap((m) => m.declarations?.provides?.commands ?? []),
    ].map((c) => c.id),
  );
  expect(
    Object.keys(HOST_CAPABILITIES).every((id) => id.startsWith("yomni.")),
  ).toBe(true);
  for (const manifest of manifests) {
    expect(manifest.id, manifest.id).toMatch(/^yomni\./);
    expect(hostCompatibilityIssues(manifest), manifest.id).toEqual([]);
    for (const id of [
      ...manifest.permissions,
      ...(manifest.extensions ?? []),
      ...Object.keys(manifest.requiresHost ?? {}),
    ])
      expect(id, manifest.id).toMatch(/^yomni\./);
    for (const service of Object.values(manifest.consumes ?? {}))
      expect(service.contract).toMatch(/^yomni\./);
    for (const section of manifest.promptSections ?? [])
      expect(section.id.startsWith(manifest.id + "."), section.id).toBe(true);
    for (const [id, service] of Object.entries(manifest.provides ?? {})) {
      expect(id).toMatch(
        new RegExp("^" + manifest.id.replaceAll(".", "\\.") + "\\."),
      );
      expect(service.contract).toMatch(/^yomni\./);
    }
    const declared = manifest.declarations;
    for (const collection of [
      declared?.provides?.commands,
      declared?.provides?.capabilities,
      declared?.provides?.providers,
      declared?.provides?.kinds,
      declared?.provides?.slots,
      declared?.provides?.ui,
    ]) {
      const ids = (collection ?? []).map((item) => item.id);
      expect(new Set(ids).size, manifest.id).toBe(ids.length);
      for (const id of ids)
        expect(id.startsWith(manifest.id + "."), id).toBe(true);
    }
    for (const command of declared?.consumes?.commands ?? [])
      if (!command.optional)
        expect(commands.has(command.id), `${manifest.id}: ${command.id}`).toBe(
          true,
        );
  }
});

it("rejects old UI aliases and execute-only commands without running their handler", () => {
  for (const slot of ["panel", "ui.panel", "workbench", "settings"])
    expect(() =>
      parsePluginManifest({
        apiVersion: 1,
        id: "example.plugin",
        name: "Example",
        version: "1",
        main: "index.js",
        extensions: [slot],
      }),
    ).toThrow();
  const registry = new CommandRegistry(() => true);
  expect(() =>
    registry.register(
      "example.plugin",
      [
        {
          id: "example.plugin.old",
          title: "Old",
          execute() {
            throw new Error("Must never execute");
          },
        } as never,
      ],
      new AbortController().signal,
    ),
  ).toThrow("execute is not supported");
});
