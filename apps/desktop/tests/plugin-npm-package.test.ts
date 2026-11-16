import { describe, expect, it } from "vitest";
import {
  parsePluginNpmPackage,
  parsePluginPackage,
  parsePluginPackagePath,
} from "@yomni/plugin-host";

const pkg = {
  name: "@example/plugin",
  version: "1.2.3",
  type: "module",
  exports: "./dist/index.js",
  dependencies: { "@vscode/ripgrep": "1.18.0" },
  yomni: {
    id: "example.plugin",
    apiVersion: 1,
    runtime: "node",
    manifest: "./dist/yomni-manifest.json",
  },
};
const declaration = { title: "Example", permissions: [] };

describe("formal npm Yomni package metadata", () => {
  it.each(["./dist/index.js", "./dist/index.mjs", "./dist/index.cjs"])(
    "derives one runtime identity with entry %s without loading code",
    (entry) => {
      const result = parsePluginPackage(
        { ...pkg, exports: entry },
        declaration,
      );
      expect(result.manifest).toMatchObject({
        id: "example.plugin",
        name: "Example",
        version: "1.2.3",
        main: entry,
      });
      expect(result.package.dependencies).toEqual(pkg.dependencies);
    },
  );

  it("accepts an explicit root export map and third-party identity", () => {
    expect(
      parsePluginPackage({ ...pkg, exports: { ".": pkg.exports } }, declaration)
        .manifest.id,
    ).toBe("example.plugin");
  });

  it.each([
    "id",
    "apiVersion",
    "name",
    "version",
    "description",
    "main",
    "kind",
    "lightweight",
  ])("rejects duplicated or obsolete declaration field %s", (key) =>
    expect(() =>
      parsePluginPackage(pkg, { ...declaration, [key]: "override" }),
    ).toThrow(),
  );

  it("does not accept the old manifest or a main-only npm package", () => {
    expect(() =>
      parsePluginNpmPackage({
        apiVersion: 1,
        id: "example.old",
        main: "index.cjs",
      }),
    ).toThrow();
    const { exports: _entry, ...withoutExport } = pkg;
    expect(() =>
      parsePluginNpmPackage({ ...withoutExport, main: "./dist/index.js" }),
    ).toThrow("root export");
  });

  it.each([
    "./../secret.json",
    "../secret.json",
    "/secret.json",
    "C:/secret.json",
    "./a\\b.json",
    "./a//b.json",
    "./a/./b.json",
    "./%2e%2e/secret.json",
    "./a.json?x",
    "./a.json#x",
  ])("rejects ambiguous or escaping package paths: %s", (path) =>
    expect(() => parsePluginPackagePath(path)).toThrow(),
  );

  it("rejects future metadata and conditional exports rather than guessing", () => {
    expect(() =>
      parsePluginNpmPackage({ ...pkg, yomni: { ...pkg.yomni, apiVersion: 2 } }),
    ).toThrow();
    expect(() =>
      parsePluginNpmPackage({
        ...pkg,
        exports: { ".": { import: "./a.js", require: "./b.cjs" } },
      }),
    ).toThrow("root export");
    expect(() =>
      parsePluginNpmPackage({ ...pkg, yomni: { ...pkg.yomni, legacy: true } }),
    ).toThrow();
  });

  it.each(["1", "01.2.3", "1.2.3-01", "latest", "^1.2.3"])(
    "requires an exact package version, not %s",
    (version) =>
      expect(() => parsePluginNpmPackage({ ...pkg, version })).toThrow(),
  );

  it("supports exact prerelease and build identifiers", () => {
    expect(
      parsePluginNpmPackage({ ...pkg, version: "1.2.3-rc.1+build.01" }).version,
    ).toBe("1.2.3-rc.1+build.01");
  });

  it("reuses namespace and permission validation at the formal package boundary", () => {
    expect(() =>
      parsePluginPackage(
        { ...pkg, yomni: { ...pkg.yomni, id: "yomni.host" } },
        declaration,
      ),
    ).toThrow("id");
    expect(() =>
      parsePluginPackage(pkg, {
        ...declaration,
        permissions: ["invalid/permission"],
      }),
    ).toThrow("permissions");
    expect(() =>
      parsePluginPackage(pkg, {
        ...declaration,
        declarations: {
          provides: {
            permissions: [{ id: "other.private", title: "Private" }],
          },
        },
      }),
    ).toThrow();
  });

  it("accepts a named frontend without claiming an isolation guarantee", () => {
    const { exports: _entry, ...withoutExport } = pkg;
    const result = parsePluginPackage(
      { ...withoutExport, yomni: { ...pkg.yomni, runtime: "frontend" } },
      {
        ...declaration,
        frontend: "panel",
        frontends: { panel: { root: "dist/ui", entry: "index.html" } },
      },
    );
    expect(result.manifest.main).toBe("");
    expect(result.manifest.lightweight).toEqual({ frontend: "panel" });
    expect(result.manifest.extensions).toEqual(["yomni.ui.panel"]);
  });

  it("rejects missing frontend references and mixed runtime declarations", () => {
    expect(() =>
      parsePluginPackage(pkg, { ...declaration, frontend: "panel" }),
    ).toThrow("frontend-only");
    const frontend = { ...pkg, yomni: { ...pkg.yomni, runtime: "frontend" } };
    expect(() => parsePluginPackage(frontend, declaration)).toThrow(
      "named frontend",
    );
    expect(() =>
      parsePluginPackage(frontend, { ...declaration, frontend: "missing" }),
    ).toThrow("frontend must be declared");
  });
});
