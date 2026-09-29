import { describe, expect, it } from "vitest";
import { parsePluginManifest } from "@modera/plugin-host";

describe("plugin manifest", () => {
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

  it("rejects unknown permissions", () => {
    expect(() =>
      parsePluginManifest({
        apiVersion: 1,
        id: "example.unsafe",
        name: "Unsafe",
        version: "1.0.0",
        main: "dist/index.js",
        permissions: ["host.everything"],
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
  const palette = { accent: "#3978f6", page: "#ffffff", card: "#ffffff", control: "#fafafa", ink: "#111111", muted: "#777777", line: "#dddddd", soft: "#eeeeee" };
  const base = { apiVersion: 1, id: "example.light-theme", name: "Light Theme", version: "1.0.0", main: "index.cjs", permissions: [] };
  const components = { radius: 10, borderWidth: 1, surface: "flat" };
  expect(parsePluginManifest({ ...base, theme: { light: palette, components } }).theme?.light).toEqual(palette);
  expect(() => parsePluginManifest({ ...base, theme: { components } })).toThrow();
});
