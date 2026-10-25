import { describe, expect, it } from "vitest";
import { parsePluginManifest } from "@anypal/plugin-host";

describe("plugin manifest", () => {
  it("supports the new panel name and refuses duplicate aliases", () => {
    const base = {
      apiVersion: 1,
      id: "example.panel",
      name: "Panel",
      version: "1.0.0",
      main: "index.cjs",
      permissions: [],
    };
    expect(
      parsePluginManifest({ ...base, extensions: ["pal.ui.panel"] }).extensions,
    ).toEqual(["pal.ui.panel"]);
    expect(() =>
      parsePluginManifest({
        ...base,
        extensions: ["pal.ui.panel", "pal.ui.panel"],
      }),
    ).toThrow("extensions");
    expect(() => parsePluginManifest({ ...base, id: "pal.host" })).toThrow(
      "id",
    );
    expect(() =>
      parsePluginManifest({ ...base, id: "pal.host.sessions" }),
    ).toThrow("id");
  });
  it("accepts current settings fields and rejects the removed group field", () => {
    const base = {
      apiVersion: 1,
      id: "example.settings",
      name: "Settings",
      version: "1.0.0",
      main: "index.cjs",
      permissions: [],
      frontends: { settings: { root: "dist/ui", entry: "index.html" } },
    };
    const settings = {
      title: "Usage",
      frontend: "settings",
      width: "wide",
      waitForReady: true,
    };
    expect(parsePluginManifest({ ...base, settings }).settings).toEqual(
      settings,
    );
    for (const group of ["workspace", "connections", "statistics", "special"])
      expect(() =>
        parsePluginManifest({ ...base, settings: { ...settings, group } }),
      ).toThrow();
  });
  it("allows host-injected settings only for plugins with an approved injection", () => {
    const manifest = {
      apiVersion: 1,
      id: "example.settings-injection",
      name: "Settings injection",
      version: "1.0.0",
      main: "index.cjs",
      permissions: ["pal.host.inject"],
      frontends: { assets: { root: "dist/ui", entry: "index.html" } },
      settings: {
        title: "Appearance",
        frontend: "assets",
        renderMode: "host-injection",
      },
    };
    expect(() => parsePluginManifest(manifest)).toThrow(
      "Host-injected settings require a host injection",
    );
    expect(
      parsePluginManifest({
        ...manifest,
        hostInjection: { frontend: "assets", script: "host.js" },
      }).settings?.renderMode,
    ).toBe("host-injection");
  });
  it("validates activation scope separately from configuration scope", () => {
    const manifest = {
      apiVersion: 1,
      id: "example.scopes",
      name: "Scopes",
      version: "1.0.0",
      main: "index.cjs",
      permissions: [],
    };
    for (const activationScope of ["global", "scoped"])
      expect(
        parsePluginManifest({
          ...manifest,
          activationScope,
          configScope: "scoped",
        }).activationScope,
      ).toBe(activationScope);
    expect(parsePluginManifest(manifest).activationScope).toBeUndefined();
    expect(() =>
      parsePluginManifest({ ...manifest, activationScope: "project" }),
    ).toThrow();
  });
  it("accepts an explicit API version and permission list", () => {
    expect(
      parsePluginManifest({
        apiVersion: 1,
        id: "example.echo",
        name: "Echo",
        version: "1.0.0",
        main: "dist/index.js",
        permissions: [],
      }).id,
    ).toBe("example.echo");
  });

  it("rejects malformed permission names before provider resolution", () => {
    expect(() =>
      parsePluginManifest({
        apiVersion: 1,
        id: "example.unsafe",
        name: "Unsafe",
        version: "1.0.0",
        main: "dist/index.js",
        permissions: ["host/everything"],
      }),
    ).toThrow();
  });
});
it("accepts bounded embedded banner images and rejects remote or executable images", () => {
  const manifest = {
    apiVersion: 1,
    id: "example.banner",
    name: "Banner",
    version: "1.0.0",
    main: "index.cjs",
    permissions: [],
  };
  expect(
    parsePluginManifest({ ...manifest, banner: "data:image/jpeg;base64,YQ==" })
      .banner,
  ).toBe("data:image/jpeg;base64,YQ==");
  for (const banner of [
    "https://example.com/banner.jpg",
    "data:image/svg+xml;base64,YQ==",
    "data:image/jpeg;base64," + "A".repeat(196608),
  ])
    expect(() => parsePluginManifest({ ...manifest, banner })).toThrow();
});

it("accepts a theme with one color mode and rejects a theme with neither", () => {
  const palette = {
    accent: "#3978f6",
    page: "#ffffff",
    card: "#ffffff",
    control: "#fafafa",
    ink: "#111111",
    muted: "#777777",
    line: "#dddddd",
    soft: "#eeeeee",
  };
  const base = {
    apiVersion: 1,
    id: "example.light-theme",
    name: "Light Theme",
    version: "1.0.0",
    main: "index.cjs",
    permissions: [],
  };
  const components = { radius: 10, borderWidth: 1, surface: "flat" };
  expect(
    parsePluginManifest({ ...base, theme: { light: palette, components } })
      .theme?.light,
  ).toEqual(palette);
  expect(() =>
    parsePluginManifest({ ...base, theme: { components } }),
  ).toThrow();
  expect(
    parsePluginManifest({
      ...base,
      theme: {
        light: palette,
        components: { ...components, surface: "glass" },
      },
    }).theme?.components.surface,
  ).toBe("glass");
});

it("requires a declared frontend and explicit host.inject grant for host code", () => {
  const base = {
    apiVersion: 1,
    id: "example.glass",
    name: "Glass",
    version: "1.0.0",
    main: "dist/index.cjs",
    permissions: ["pal.host.inject"],
    frontends: { assets: { root: "dist/ui", entry: "index.html" } },
    hostInjection: {
      frontend: "assets",
      script: "host.js",
      stylesheet: "host.css",
    },
  };
  expect(parsePluginManifest(base).hostInjection).toEqual(base.hostInjection);
  expect(() => parsePluginManifest({ ...base, permissions: [] })).toThrow(
    "pal.host.inject",
  );
  expect(() =>
    parsePluginManifest({
      ...base,
      hostInjection: { frontend: "missing", script: "host.js" },
    }),
  ).toThrow("frontend");
  expect(() =>
    parsePluginManifest({
      ...base,
      hostInjection: { frontend: "assets", script: "../escape.js" },
    }),
  ).toThrow();
});

it("keeps ordinary settings pages standard and permits an explicit wide opt-in", () => {
  const base = {
    apiVersion: 1,
    id: "example.document",
    name: "Document",
    version: "1.0.0",
    main: "index.cjs",
    permissions: [],
    frontends: { settings: { root: "dist/ui", entry: "index.html" } },
    settings: { title: "Document", frontend: "settings" },
  };
  expect(parsePluginManifest(base).settings?.width).toBeUndefined();
  expect(
    parsePluginManifest({
      ...base,
      settings: { ...base.settings, width: "wide" },
    }).settings?.width,
  ).toBe("wide");
  expect(() =>
    parsePluginManifest({
      ...base,
      settings: { ...base.settings, width: "2000px" },
    }),
  ).toThrow();
});
