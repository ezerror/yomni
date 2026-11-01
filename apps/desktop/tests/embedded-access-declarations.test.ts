import { workspaceShellSource } from "../src/main/plugins/embedded/workspace-modes";
import { describe, expect, it } from "vitest";
import { parsePluginManifest } from "@anypal/plugin-host";
import { electronPlatformSource } from "../src/main/platform/electron-platform-source";
import { workspaceBindingsSource } from "../src/main/plugins/embedded/workspace-bindings";
import { conversationProviderSource } from "../src/main/plugins/embedded/conversations";
import { conversationRunsSource } from "../src/main/plugins/embedded/conversation-runs";
import { executorSource } from "../src/main/plugins/embedded/executors";
import { appShellSource } from "../src/main/plugins/embedded/app-shell";
import { readPluginManifest } from "./fixtures/plugin-package";
import { fileURLToPath } from "node:url";
import { readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { collectPluginAccess } from "../src/renderer/src/features/settings/plugins/plugin-access-catalog";
const interaction = readPluginManifest(
  fileURLToPath(new URL("../../../plugins/interaction", import.meta.url)),
);

// Construct declarations without activating providers or opening user data.
const sources = [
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
  workspaceBindingsSource({} as never),
  conversationProviderSource({ conversations: {} } as never).source,
  conversationRunsSource({} as never),
  executorSource(() => ({}) as never),
  workspaceShellSource,
  appShellSource(() => {}),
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
            existsSync(join(directory, entry.name, "pal-manifest.json")),
        )
        .map((entry) => readPluginManifest(join(directory, entry.name))),
    ];
    const incomplete = manifests.flatMap((manifest) =>
      collectPluginAccess(manifest, [], undefined, "en", manifests)
        .requested.filter((row) => row.effect === "unspecified")
        .map((row) => `${manifest.id}: ${row.technicalTarget}`),
    );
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
    ]);
    const missing = sources.flatMap((source) =>
      (source.manifest.declarations?.consumes?.access ?? [])
        .filter((use) => !published.has(use.id))
        .map((use) => use.id),
    );
    expect(missing).toEqual([]);
  });
});
