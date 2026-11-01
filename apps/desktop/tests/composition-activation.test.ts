import { expect, it } from "vitest";
import {
  dumpComposition,
  parseCompositionDocument,
  parsePluginManifest,
  PluginRuntime,
  requestedPlugins,
  resolveComposition,
  startupPlugins,
  type CompositionLayer,
} from "@anypal/plugin-host";

function layer(
  level: CompositionLayer["level"],
  plugins: Record<string, unknown>,
): CompositionLayer {
  return {
    level,
    path: `${level}.yml`,
    document: parseCompositionDocument({
      version: 1,
      profiles: { default: { plugins } },
    }),
  };
}

it("preserves startup as the existing default while separating enabled demand providers", () => {
  const resolved = resolveComposition({
    profile: "default",
    known: [
      "example.home",
      "example.lazy",
      "example.disabled",
      "example.invalid",
    ],
    fields: {
      "example.invalid": {
        count: { type: "number", title: "Count", default: 1 },
      },
    },
    layers: [
      layer("default", {
        "example.home": { enabled: true },
        "example.lazy": { enabled: true, activation: "on-demand" },
        "example.disabled": { enabled: false, activation: "startup" },
        "example.invalid": {
          enabled: true,
          activation: "startup",
          config: { count: "invalid" },
        },
        "example.missing": { enabled: true, activation: "on-demand" },
      }),
    ],
  });
  expect([...requestedPlugins(resolved)]).toEqual([
    "example.home",
    "example.lazy",
  ]);
  expect([...startupPlugins(resolved)]).toEqual(["example.home"]);
  expect(resolved.plugins["example.home"]).toMatchObject({
    activation: "startup",
    activationSource: "default",
  });
  expect(resolved.plugins["example.missing"]).toMatchObject({
    enabled: false,
    activation: "on-demand",
  });
});

it("retracts only the current layer's activation override and ignores project policy", () => {
  const resolved = resolveComposition({
    profile: "default",
    known: ["example.lazy"],
    layers: [
      layer("default", {
        "example.lazy": { enabled: true, activation: "startup" },
      }),
      layer("global", { "example.lazy": { activation: "on-demand" } }),
      layer("overlay", { "example.lazy": { activation: "startup" } }),
      layer("overlay", { "example.lazy": { activation: null } }),
      layer("project", { "example.lazy": { activation: "startup" } }),
    ],
  });
  expect(resolved.plugins["example.lazy"]).toMatchObject({
    enabled: true,
    activation: "on-demand",
    activationSource: "global",
  });
  expect(startupPlugins(resolved).size).toBe(0);
  expect(resolved.warnings).toHaveLength(1);
  expect(dumpComposition(resolved)).toMatchObject({
    plugins: {
      "example.lazy": { activation: "on-demand", activationSource: "global" },
    },
  });
  const noOverride = resolveComposition({
    profile: "default",
    known: ["example.lazy"],
    layers: [
      layer("global", {
        "example.lazy": { enabled: true, activation: "on-demand" },
      }),
      layer("overlay", { "example.lazy": { activation: null } }),
    ],
  });
  expect(noOverride.plugins["example.lazy"]!.activation).toBe("on-demand");
});

it("validates activation policy without changing the composition version", () => {
  expect(() =>
    layer("global", { "example.lazy": { activation: "lazy" } }),
  ).toThrow();
  expect(() =>
    parseCompositionDocument({ version: 2, profiles: {} }),
  ).toThrow();
});

it("starts only composition roots and loads a demand consumer's declared provider when requested", async () => {
  const loaded: string[] = [];
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "fixture-storage",
  );
  const home = "example.home",
    provider = "example.data",
    consumer = "example.lazy";
  runtime.add({
    manifest: parsePluginManifest({
      apiVersion: 1,
      id: home,
      name: "Home",
      version: "1.0.0",
      main: "embedded",
      permissions: [],
      declarations: {},
    }),
    load: async () => {
      loaded.push(home);
      return { activate: async () => ({}) };
    },
  });
  runtime.add({
    manifest: parsePluginManifest({
      apiVersion: 1,
      id: provider,
      name: "Data",
      version: "1.0.0",
      main: "embedded",
      permissions: [],
      declarations: {},
      provides: {
        "example.data.records": { contract: "example.records", apiVersion: 1 },
      },
    }),
    load: async () => {
      loaded.push(provider);
      return {
        activate: async () => ({
          services: {
            "example.data.records": {
              contract: "example.records",
              apiVersion: 1,
              methods: { read: { call: async () => "ready" } },
            },
          },
        }),
      };
    },
  });
  runtime.add({
    manifest: parsePluginManifest({
      apiVersion: 1,
      id: consumer,
      name: "Lazy",
      version: "1.0.0",
      main: "embedded",
      permissions: [],
      declarations: {},
      consumes: {
        records: { contract: "example.records", apiVersion: 1, autoBind: true },
      },
    }),
    load: async () => {
      loaded.push(consumer);
      return {
        activate: async (context) => {
          expect(await context.services!.records!.call("read", {})).toBe(
            "ready",
          );
          return {};
        },
      };
    },
  });
  const resolved = resolveComposition({
    profile: "default",
    known: [home, provider, consumer],
    layers: [
      layer("default", {
        [home]: { enabled: true, activation: "startup" },
        [provider]: { enabled: true, activation: "on-demand" },
        [consumer]: { enabled: true, activation: "on-demand" },
      }),
    ],
  });
  try {
    await runtime.reconcile(
      requestedPlugins(resolved),
      resolved.serviceBindings,
      startupPlugins(resolved),
    );
    expect(loaded).toEqual([home]);
    await runtime.demand(consumer);
    expect(loaded).toEqual([home, provider, consumer]);
  } finally {
    await runtime.close();
  }
});
