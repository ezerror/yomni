import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { buildPlugin } from "../tools/plugin-build/build.mjs";
import { localPluginSource } from "../apps/desktop/src/main/plugins/local-plugin-source";
async function fixture(
  options: {
    type?: "module" | "commonjs";
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    source: string;
    files?: Record<string, string>;
  },
  run: (root: string) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), "pal-own-dependencies-"));
  try {
    const type = options.type ?? "commonjs";
    const files = {
      "package.json": JSON.stringify({
        name: "@example/plugin",
        version: "1.0.0",
        type,
        exports: type === "module" ? "./dist/index.mjs" : "./dist/index.cjs",
        pal: {
          id: "example.plugin",
          apiVersion: 1,
          runtime: "node",
          manifest: "./pal-manifest.json",
        },
        dependencies: options.dependencies,
        devDependencies: options.devDependencies,
      }),
      "pal-manifest.json": JSON.stringify({
        title: "Dependency fixture",
        permissions: [],
      }),
      "src/index.ts": options.source,
      ...options.files,
    };
    for (const [path, content] of Object.entries(files)) {
      const file = join(root, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content);
    }
    await run(root);
  } finally {
    const checked = relative(tmpdir(), root);
    if (!checked || checked.startsWith("..") || isAbsolute(checked))
      throw Error("Unsafe fixture cleanup");
    await rm(root, { recursive: true, force: true });
  }
}
const dependency = {
  "node_modules/tiny-pure-dep/package.json": JSON.stringify({
    name: "tiny-pure-dep",
    version: "1.0.0",
    main: "index.js",
  }),
  "node_modules/tiny-pure-dep/index.js": 'exports.MARKER="PLUGIN-OWNED-TOKEN";',
};
const source =
  'import {MARKER} from "tiny-pure-dep";export const marker=MARKER;export const activate=async()=>({});';
describe("plugin-owned dependency resolution", () => {
  it("bundles build-only JavaScript without runtime dependency lookup", () =>
    fixture(
      {
        devDependencies: { "tiny-pure-dep": "1.0.0" },
        source,
        files: dependency,
      },
      async (root) => {
        await buildPlugin(root);
        const code = await readFile(join(root, "dist/index.cjs"), "utf8");
        expect(code).toContain("PLUGIN-OWNED-TOKEN");
        expect(code).not.toContain('require("tiny-pure-dep")');
        const plugin = await localPluginSource(root);
        expect(((await plugin.load()) as { marker?: string }).marker).toBe(
          "PLUGIN-OWNED-TOKEN",
        );
      },
    ));
  it.each(["commonjs", "module"] as const)(
    "uses ordinary %s resolution from the plugin's own tree",
    (type) =>
      fixture(
        {
          type,
          dependencies: { "tiny-pure-dep": "1.0.0" },
          source,
          files: dependency,
        },
        async (root) => {
          const previous = process.env.NODE_PATH;
          await buildPlugin(root);
          const plugin = await localPluginSource(root);
          expect(((await plugin.load()) as { marker?: string }).marker).toBe(
            "PLUGIN-OWNED-TOKEN",
          );
          expect(process.env.NODE_PATH).toBe(previous);
        },
      ),
  );
  it("does not borrow a missing production dependency from the host", () =>
    fixture(
      {
        dependencies: { "better-sqlite3": "13.0.3" },
        source:
          'import Database from "better-sqlite3";export const kind=typeof Database;export const activate=async()=>({});',
      },
      async (root) => {
        await buildPlugin(root);
        const plugin = await localPluginSource(root);
        await expect(plugin.load()).rejects.toThrow(/better-sqlite3/);
      },
    ));
  it("rejects undeclared imports even if a module exists in a developer checkout", () =>
    fixture({ source, files: dependency }, async (root) => {
      await expect(buildPlugin(root)).rejects.toThrow(/Undeclared dependency/);
    }));
  it("diagnoses a missing build dependency", () =>
    fixture(
      { devDependencies: { "tiny-pure-dep": "1.0.0" }, source },
      async (root) => {
        await expect(buildPlugin(root)).rejects.toThrow(
          /cannot find dependency/,
        );
      },
    ));
});
