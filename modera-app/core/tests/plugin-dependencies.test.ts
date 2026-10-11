import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import {
  buildPlugin,
  hostProvided,
  repoRoot,
} from "../tools/plugin-build/build.mjs";
import { localPluginSource } from "../apps/desktop/src/main/plugins/local-plugin-source";

const manifest = (id: string) =>
  JSON.stringify({
    apiVersion: 1,
    id,
    name: id,
    version: "0.1.0",
    main: "dist/index.cjs",
    permissions: [],
  });

/** Writes a throwaway plugin directory, optionally outside the repository. */
async function tempPlugin(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "modera-dep-"));
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return root;
}

async function withPlugin(
  files: Record<string, string>,
  run: (root: string) => Promise<void>,
) {
  const root = await tempPlugin(files);
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const pureDependency = {
  "node_modules/tiny-pure-dep/package.json": JSON.stringify({
    name: "tiny-pure-dep",
    version: "1.0.0",
    main: "index.js",
  }),
  "node_modules/tiny-pure-dep/index.js":
    'exports.MARKER = "BUNDLED-TOKEN-7f3a";',
};

describe("plugin dependencies", () => {
  it("bundles a pure JavaScript dependency into the artifact", async () => {
    await withPlugin(
      {
        "plugin.json": manifest("test.pure"),
        "src/index.ts":
          'import { MARKER } from "tiny-pure-dep";\n' +
          "export const marker = MARKER;\n" +
          "export const activate = async () => ({});\n",
        ...pureDependency,
      },
      async (root) => {
        await buildPlugin(root);
        const artifact = await readFile(join(root, "dist/index.cjs"), "utf8");
        expect(artifact).toContain("BUNDLED-TOKEN-7f3a");
        // No runtime resolution is needed once the dependency is inlined.
        expect(artifact).not.toContain('require("tiny-pure-dep")');

        const source = await localPluginSource(root);
        const module = (await source.load()) as { marker?: string };
        expect(module.marker).toBe("BUNDLED-TOKEN-7f3a");
      },
    );
  });

  it("keeps a host-provided module external and loads it from outside the repository", async () => {
    await withPlugin(
      {
        "plugin.json": manifest("test.native"),
        "src/index.ts":
          'import Database from "better-sqlite3";\n' +
          "export const kind = typeof Database;\n" +
          "export const activate = async () => ({});\n",
      },
      async (root) => {
        await buildPlugin(root);
        const artifact = await readFile(join(root, "dist/index.cjs"), "utf8");
        expect(artifact).toContain('require("better-sqlite3")');

        // The plugin sits outside the application tree, so it can only resolve
        // the host's copy because the host appends its own module paths.
        const source = await localPluginSource(root);
        const module = (await source.load()) as { kind?: string };
        expect(module.kind).toBe("function");
      },
    );
  });

  it("fails with an actionable message when a dependency is not installed", async () => {
    await withPlugin(
      {
        "plugin.json": manifest("test.missing"),
        "src/index.ts":
          'import missing from "definitely-not-installed-xyz";\n' +
          "export const activate = async () => { void missing; return {}; };\n",
      },
      async (root) => {
        await expect(buildPlugin(root)).rejects.toThrow(
          /cannot find dependency "definitely-not-installed-xyz"/,
        );
      },
    );
  });

  it("refuses to bundle a native module that is not host-provided", async () => {
    await withPlugin(
      {
        "plugin.json": manifest("test.fakenative"),
        "src/index.ts":
          'import fake from "fake-native";\n' +
          "export const activate = async () => { void fake; return {}; };\n",
        "node_modules/fake-native/package.json": JSON.stringify({
          name: "fake-native",
          version: "1.0.0",
          main: "index.js",
        }),
        "node_modules/fake-native/index.js":
          'module.exports = require("./build/Release/fake.node");\n',
        "node_modules/fake-native/build/Release/fake.node": "binary",
      },
      async (root) => {
        await expect(buildPlugin(root)).rejects.toThrow(
          /native module cannot be bundled/,
        );
      },
    );
  });

  it("only lists host modules the host can actually resolve", () => {
    const require = createRequire(join(repoRoot, "package.json"));
    expect(hostProvided.length).toBeGreaterThan(0);
    for (const name of hostProvided)
      expect(() => require.resolve(name), name).not.toThrow();
  });
});
