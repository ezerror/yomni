import { CommandRegistry } from "../packages/plugin-host/src/command-registry";
import { expect, it } from "vitest";
import { readdir, readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import {
  HOST_CAPABILITIES,
  hostCompatibilityIssues,
  FILE_COMMAND_DEFINITIONS,
  PROCESS_COMMAND_DEFINITIONS,
  CLIPBOARD_COMMAND_DEFINITIONS,
  RESOURCE_COMMAND_DEFINITIONS,
  CONNECTION_TASK_COMMAND_DEFINITIONS,
  PUBLIC_COMMAND_DEFINITIONS,
  FRONTEND_COMMAND_DEFINITIONS,
} from "@modera/contracts";
import { parsePluginManifest } from "@modera/plugin-host";
import {
  decodePackage,
  digest,
} from "../apps/desktop/src/main/plugins/plugin-package";

it("keeps every current first-party extension declaration in PAL with resolvable command references", async () => {
  const root = resolve("../../plugins");
  const directories = await readdir(root).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const manifests = directories.length
    ? await Promise.all(
        directories
          .filter((name) => name.startsWith("pal-"))
          .map(async (name) =>
            parsePluginManifest(
              JSON.parse(
                await readFile(join(root, name, "plugin.json"), "utf8"),
              ),
            ),
          ),
      )
    : await (async () => {
        const lock = JSON.parse(
          await readFile("core/plugin-packages/lock.json", "utf8"),
        ) as { plugins: { id: string; package: string; sha256: string }[] };
        return Promise.all(
          lock.plugins
            .filter((item) => item.id.startsWith("pal."))
            .map(async (item) => {
              const bytes = await readFile(
                join("core/plugin-packages", item.package),
              );
              expect(digest(bytes)).toBe(item.sha256);
              return decodePackage(bytes).manifest;
            }),
        );
      })();
  expect(manifests.length).toBeGreaterThan(0);
  const commands = new Set(
    [
      ...FILE_COMMAND_DEFINITIONS,
      ...PROCESS_COMMAND_DEFINITIONS,
      ...CLIPBOARD_COMMAND_DEFINITIONS,
      ...RESOURCE_COMMAND_DEFINITIONS,
      ...CONNECTION_TASK_COMMAND_DEFINITIONS,
      ...PUBLIC_COMMAND_DEFINITIONS,
      ...FRONTEND_COMMAND_DEFINITIONS,
      { id: "pal.files.open" },
      { id: "pal.files.add-to-chat" },
      { id: "pal.files.save-as" },
      { id: "pal.host.browser.open" },
      ...manifests.flatMap((m) => m.declarations?.provides?.commands ?? []),
    ].map((c) => c.id),
  );
  expect(
    Object.keys(HOST_CAPABILITIES).every((id) => id.startsWith("pal.")),
  ).toBe(true);
  for (const manifest of manifests) {
    expect(manifest.id, manifest.id).toMatch(/^pal\./);
    expect(hostCompatibilityIssues(manifest), manifest.id).toEqual([]);
    for (const id of [
      ...manifest.permissions,
      ...(manifest.extensions ?? []),
      ...Object.keys(manifest.requiresHost ?? {}),
    ])
      expect(id, manifest.id).toMatch(/^pal\./);
    for (const service of Object.values(manifest.consumes ?? {}))
      expect(service.contract).toMatch(/^pal\./);
    for (const section of manifest.promptSections ?? [])
      expect(section.id.startsWith(manifest.id + "."), section.id).toBe(true);
    for (const [id, service] of Object.entries(manifest.provides ?? {})) {
      expect(id).toMatch(
        new RegExp("^" + manifest.id.replaceAll(".", "\\.") + "\\."),
      );
      expect(service.contract).toMatch(/^pal\./);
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
