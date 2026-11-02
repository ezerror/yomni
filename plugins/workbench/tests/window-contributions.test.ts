import { expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import {
  PluginRuntime,
  parsePluginManifest,
  parsePluginPackage,
} from "@anypal/plugin-host";
import { WORKSPACE_MODE_SLOT } from "@anypal/contracts";
import type { PluginContext } from "@anypal/contracts/plugin";
import {
  ApplicationAppearanceClient,
  APPLICATION_APPEARANCE_CONTRACT,
} from "@anypal/plugin-sdk/application-appearance";
import {
  PLATFORM_WINDOW_CONTENT_KIND,
  PLATFORM_MAIN_WINDOW_SLOT,
} from "@anypal/contracts/platform-window";

it("activates the actual workbench package and contributes its windows without loading domain providers", async () => {
  const directory = fileURLToPath(new URL("../", import.meta.url));
  const storage = await mkdtemp(join(tmpdir(), "pal-workbench-window-"));
  const { manifest } = parsePluginPackage(
    JSON.parse(await readFile(join(directory, "package.json"), "utf8")),
    JSON.parse(await readFile(join(directory, "pal-manifest.json"), "utf8")),
  );
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (owner) => join(storage, owner),
  );
  const kinds = [
    {
      id: PLATFORM_WINDOW_CONTENT_KIND,
      version: 1,
      mode: "ui" as const,
      contextSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      contentSchema: {
        type: "object",
        properties: { frontend: { type: "string" } },
        required: ["frontend"],
        additionalProperties: false,
      },
    },
  ];
  const slots = [
    {
      id: PLATFORM_MAIN_WINDOW_SLOT,
      version: 1,
      kind: { id: PLATFORM_WINDOW_CONTENT_KIND, version: 1 },
    },
  ];
  runtime.add({
    manifest: parsePluginManifest({
      id: "pal.platform-electron",
      name: "Native window ports",
      version: "1.0.0",
      apiVersion: 1,
      main: "fixture",
      permissions: [],
      contributions: ["kinds", "slots"],
      declarations: { provides: { kinds, slots } },
    }),
    load: async () => ({ activate: async () => ({ kinds, slots }) }),
  });
  const require = createRequire(import.meta.url);
  runtime.add({
    manifest,
    resourcePath: directory,
    load: async () => {
      const entry = require.resolve(join(directory, manifest.main!));
      delete require.cache[entry];
      return require(entry);
    },
  });
  let consumer!: PluginContext;
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.appearance-client",
      name: "Appearance settings",
      version: "1.0.0",
      apiVersion: 1,
      main: "fixture",
      permissions: [
        "pal.app-shell.appearance.read",
        "pal.app-shell.appearance.write",
      ],
      consumes: {
        appearance: { ...APPLICATION_APPEARANCE_CONTRACT, autoBind: true },
      },
      declarations: {},
    }),
    load: async () => ({
      activate: async (host) => {
        consumer = host;
      },
    }),
  });
  const wanted = new Set([
    "pal.platform-electron",
    manifest.id,
    "example.appearance-client",
  ]);
  try {
    await runtime.reconcile(new Set(wanted));
    expect(
      runtime.list().map(({ manifest, state, error }) => ({
        id: manifest.id,
        state,
        error,
      })),
    ).toEqual([
      { id: "pal.platform-electron", state: "active", error: undefined },
      { id: "pal.app-shell", state: "active", error: undefined },
      { id: "example.appearance-client", state: "active", error: undefined },
    ]);
    expect(
      runtime.slots.resolve(
        "pal.platform-electron",
        PLATFORM_MAIN_WINDOW_SLOT,
        {},
        "",
      ).matches,
    ).toMatchObject([
      {
        owner: "pal.app-shell",
        contribution: { content: { frontend: "main" } },
      },
    ]);
    expect(
      runtime.slots.resolve(
        "pal.app-shell",
        WORKSPACE_MODE_SLOT,
        { locale: "en" },
        "",
      ).matches,
    ).toMatchObject([
      {
        owner: "pal.app-shell",
        contribution: {
          content: { title: "Projects", component: { module: "projects" } },
        },
      },
    ]);
    const appearance = new ApplicationAppearanceClient(
      consumer.services!.appearance!,
    );
    expect(await appearance.snapshot()).toEqual({
      revision: 0,
      mode: "system",
    });
    const changes = appearance.changes();
    const changed = changes.next();
    expect(await appearance.setMode("dark")).toEqual({
      revision: 1,
      mode: "dark",
    });
    expect((await changed).value).toEqual({ revision: 1, mode: "dark" });
    await changes.return?.();
    expect(
      JSON.parse(
        await readFile(join(storage, manifest.id, "preferences.json"), "utf8"),
      ),
    ).toEqual({ revision: 1, mode: "dark" });
    await runtime.close();
    await runtime.reconcile(new Set(wanted));
    expect(
      runtime.list().map(({ manifest, state, error }) => ({
        id: manifest.id,
        state,
        error,
      })),
    ).toEqual([
      { id: "pal.platform-electron", state: "active", error: undefined },
      { id: "pal.app-shell", state: "active", error: undefined },
      { id: "example.appearance-client", state: "active", error: undefined },
    ]);
    expect(
      await new ApplicationAppearanceClient(
        consumer.services!.appearance!,
      ).snapshot(),
    ).toEqual({ revision: 1, mode: "dark" });
  } finally {
    await runtime.close();
    await rm(storage, { recursive: true, force: true });
  }
});
