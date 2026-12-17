import {
  DirectoryGrantRegistry,
  directoryGrantsSource,
} from "../src/main/platform/directory-grants-source";
import { configurationLifecycleSource } from "../src/main/platform/configuration-lifecycle-source";
import { commandsSource } from "../src/main/platform/commands-source";
import { diagnosticsSource } from "../src/main/platform/diagnostics-source";
import { networkSource } from "../src/main/platform/network-source";
import { storageSource } from "../src/main/platform/storage-source";
import { resourceUsageSource } from "../src/main/platform/resource-usage-source";
import { WorkPower } from "../src/main/platform/work-power";
import { workPowerSource } from "../src/main/platform/work-power-source";
import { globalShortcutsSource } from "../src/main/platform/global-shortcuts-source";
import { uiFramesSource } from "../src/main/platform/ui-frames-source";
import { pluginPlatformSource } from "../src/main/platform/plugin-platform-source";
import { describe, expect, it } from "vitest";
import { parsePluginManifest } from "@yomni/plugin-host";
import { electronPlatformSource } from "../src/main/platform/electron-platform-source";
import { readPluginManifest } from "./fixtures/plugin-package";
import { fileURLToPath } from "node:url";
import { readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { collectPluginAccess } from "@yomni/ui/plugin-access-catalog";
import type { PluginStatus } from "@yomni/contracts";
const interaction = readPluginManifest(
  fileURLToPath(new URL("../../../plugins/interaction", import.meta.url)),
);
const runs = readPluginManifest(
  fileURLToPath(new URL("../../../plugins/runs", import.meta.url)),
);

// Construct declarations without activating providers or opening user data.
const sources = [
  directoryGrantsSource(new DirectoryGrantRegistry(async (owner) => owner)),
  configurationLifecycleSource({ forget: async () => {} }),
  diagnosticsSource({} as never, {
    save: async () => ({ saved: false }),
    open: async () => {},
  }),
  commandsSource({
    list: () => [],
    executeMenu: async () => {},
    execute: async () => {},
  }),
  networkSource({
    start() {},
    close: async () => {},
    status: async () => ({ platform: "test", systemProxy: "" }),
    configure: async () => {},
    resolveProxy: async () => "DIRECT",
    probe: async () => ({ status: 200 }),
    fetch,
  }),
  storageSource({
    measure: async () => ({ totalBytes: 0, buckets: [], measuredAt: 0 }),
  }),
  resourceUsageSource({
    processInventory: () => [],
    applicationMetrics: () => [],
  }),
  workPowerSource(new WorkPower({ start: () => 0, stop: () => {} })),
  globalShortcutsSource({ isRegistered: () => false, register: () => true, unregister: () => {} }),
  uiFramesSource({
    snapshot: async () => ({}) as never,
    action: async () => ({}) as never,
  }),
  pluginPlatformSource({ plugins: {} as never }),
  {
    manifest: readPluginManifest(
      fileURLToPath(new URL("../../../plugins/workspaces", import.meta.url)),
    ),
  },
  {
    manifest: readPluginManifest(
      fileURLToPath(new URL("../../../plugins/projects", import.meta.url)),
    ),
  },
  electronPlatformSource({
    shell: { openPath: async () => "" },
    openers: { list: async () => [], open: async () => false },
  }),
  {
    manifest: readPluginManifest(
      fileURLToPath(
        new URL("../../../plugins/conversation-views", import.meta.url),
      ),
    ),
  },
];

describe("embedded access declarations", () => {
  it("resolves the complete first-party capability inventory without incomplete operations", () => {
    const directory = fileURLToPath(
      new URL("../../../plugins", import.meta.url),
    );
    const manifests = [
      ...sources.map((source) => source.manifest),
      ...readdirSync(directory, { withFileTypes: true })
        .filter(
          (entry) =>
            entry.isDirectory() &&
            existsSync(join(directory, entry.name, "yomni-manifest.json")),
        )
        .map((entry) => readPluginManifest(join(directory, entry.name))),
    ];
    const incomplete = manifests.flatMap((manifest) => {
      const missingOptional = Object.entries(manifest.consumes ?? {}).filter(
        ([, requirement]) =>
          requirement.optional &&
          !manifests.some((provider) =>
            Object.values(provider.provides ?? {}).some(
              (offer) =>
                offer.contract === requirement.contract &&
                offer.apiVersion === requirement.apiVersion &&
                (offer.transport ?? "clone") ===
                  (requirement.transport ?? "clone"),
            ),
          ),
      );
      const unavailableRows = new Set(
        missingOptional.map(([alias]) => `service:${alias}`),
      );
      if (missingOptional.length) {
        const consumer = {
          manifest,
          granted: true,
          effectiveEnabled: true,
          serviceConnections: missingOptional.map(([alias, requirement]) => ({
            alias,
            requirement,
            state: "provider-missing",
            restartRequired: false,
          })),
        } as unknown as PluginStatus;
        const runtimeRows = collectPluginAccess(
          manifest,
          [],
          consumer,
          "en",
          manifests,
        ).requested;
        for (const id of unavailableRows)
          expect(runtimeRows.find((row) => row.id === id)).toMatchObject({
            effect: "unspecified",
            state: "provider-missing",
          });
      }
      return collectPluginAccess(manifest, [], undefined, "en", manifests)
        .requested.filter(
          (row) => row.effect === "unspecified" && !unavailableRows.has(row.id),
        )
        .map((row) => `${manifest.id}: ${row.technicalTarget}`);
    });
    expect(incomplete).toEqual([]);
  });
  it.each(sources.map((source) => [source.manifest.id, source] as const))(
    "%s uses the same manifest syntax and complete presentation as external plugins",
    (_id, source) => {
      const manifest = parsePluginManifest(source.manifest);
      const access = manifest.declarations?.provides?.access ?? [];
      for (const definition of access) {
        expect(definition.group?.title).toBeTruthy();
        expect(definition.group?.locales?.zh?.title).toBeTruthy();
        expect(definition.locales?.zh?.title).toBeTruthy();
        expect(definition.locales?.zh?.description).toBeTruthy();
        if (
          definition.target.kind === "service-method" ||
          definition.target.kind === "service-event"
        ) {
          expect(definition.title).not.toBe(definition.target.operation);
        }
      }
      const described = new Set(
        access.flatMap((definition) =>
          definition.target.kind === "command" ||
          definition.target.kind === "permission"
            ? [definition.target.id]
            : [],
        ),
      );
      const missing = [
        ...(manifest.declarations?.provides?.commands ?? []),
        ...(manifest.declarations?.provides?.permissions ?? []),
      ].filter((definition) => !described.has(definition.id));
      expect(missing.map((definition) => definition.id)).toEqual([]);
    },
  );

  it("resolves declared service uses after normalizing operation identifiers", () => {
    const published = new Set([
      ...sources.flatMap((source) =>
        (source.manifest.declarations?.provides?.access ?? []).map(
          (definition) => definition.id,
        ),
      ),
      ...(interaction.declarations?.provides?.access ?? []).map(
        (definition) => definition.id,
      ),
      ...(runs.declarations?.provides?.access ?? []).map(
        (definition) => definition.id,
      ),
    ]);
    const missing = sources.flatMap((source) =>
      (source.manifest.declarations?.consumes?.access ?? [])
        .filter((use) => !published.has(use.id))
        .map((use) => use.id),
    );
    expect(missing).toEqual([]);
  });
});
