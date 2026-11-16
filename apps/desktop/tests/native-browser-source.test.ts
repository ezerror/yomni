import { expect, it } from "vitest";
import {
  parsePluginManifest,
  PluginRuntime,
  type PluginSource,
} from "@yomni/plugin-host";
import { validateDeclarations } from "../../../packages/plugin-host/src/declarations";
import type { PluginContext } from "@yomni/contracts";
import {
  nativeBrowserSource,
  NATIVE_BROWSER_OWNER,
} from "../src/main/platform/native-browser-source";
import { DESKTOP_DATA_OWNER } from "../src/main/plugins/embedded/desktop-data";

it("declares the native conversation dependency and publishes exactly its browser permission", async () => {
  const source = nativeBrowserSource();
  const manifest = parsePluginManifest(source.manifest);
  expect(manifest.dependencies).toEqual([
    { id: DESKTOP_DATA_OWNER, version: "1.0.0" },
  ]);
  const contributions = await (
    await source.load()
  ).activate({} as PluginContext);
  expect(() => validateDeclarations(manifest, contributions)).not.toThrow();
  expect(contributions?.permissions?.map(({ id }) => id)).toEqual([
    "yomni.browser.control",
  ]);
  expect(manifest.declarations?.provides?.access).toEqual([
    expect.objectContaining({
      effect: "execute",
      target: { kind: "permission", id: "yomni.browser.control" },
    }),
  ]);
});

it("registers the permission only while its native dependency is available", async () => {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "unused",
  );
  const source: PluginSource = {
    manifest: parsePluginManifest({
      id: DESKTOP_DATA_OWNER,
      name: "Native conversation client fixture",
      version: "1.0.0",
      apiVersion: 1,
      main: "fixture",
      permissions: [],
      declarations: {},
    }),
    load: async () => ({ activate: async () => ({}) }),
  };
  runtime.add(source);
  runtime.add(nativeBrowserSource());
  const consumer = "example.page-consumer";
  runtime.add({
    manifest: parsePluginManifest({
      id: consumer,
      name: "Page consumer",
      version: "1.0.0",
      apiVersion: 1,
      main: "fixture",
      permissions: ["yomni.browser.control"],
      declarations: {},
    }),
    load: async () => ({ activate: async () => ({}) }),
  });
  try {
    const selected = new Set([
      consumer,
      NATIVE_BROWSER_OWNER,
      DESKTOP_DATA_OWNER,
    ]);
    await runtime.reconcile(selected);
    expect(runtime.available(consumer)).toBe(true);
    expect(runtime.permissions.owner("yomni.browser.control")).toBe(
      NATIVE_BROWSER_OWNER,
    );
    const signal = runtime.lifetime(consumer).signal;

    selected.delete(DESKTOP_DATA_OWNER);
    await runtime.reconcile(selected);
    expect(runtime.available(NATIVE_BROWSER_OWNER)).toBe(false);
    expect(runtime.available(consumer)).toBe(false);
    expect(signal.aborted).toBe(true);
    expect(runtime.permissions.owner("yomni.browser.control")).toBeUndefined();
  } finally {
    await runtime.close();
  }
});
