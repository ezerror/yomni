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
