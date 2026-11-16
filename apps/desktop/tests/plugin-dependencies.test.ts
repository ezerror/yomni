import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, isAbsolute, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { build } from "esbuild";
import { buildPlugin } from "../tools/plugin-build/build.mjs";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";
async function fixture(
  options: {
    type?: "module" | "commonjs";
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    source: string;
    files?: Record<string, string>;
    outsideHost?: boolean;
  },
  run: (root: string) => Promise<void>,
) {
  if (
    options.outsideHost &&
    process.platform === "win32" &&
    !process.env.LOCALAPPDATA
  )
    throw new Error(
      "An OS temporary directory is required for dependency fixtures",
    );
  const temporary = options.outsideHost
    ? process.platform === "win32"
      ? join(process.env.LOCALAPPDATA!, "Temp")
      : "/tmp"
    : tmpdir();
  if (options.outsideHost) {
    const inside = relative(resolve("../.."), temporary);
    if (!inside || (!inside.startsWith("..") && !isAbsolute(inside)))
      throw new Error(
        "Missing-dependency fixtures must be outside the host tree",
      );
  }
  await mkdir(temporary, { recursive: true });
  const root = await mkdtemp(join(temporary, "yomni-own-dependencies-"));
  try {
    const type = options.type ?? "commonjs";
    const files = {
      "package.json": JSON.stringify({
        name: "@example/plugin",
        version: "1.0.0",
        type,
        exports: type === "module" ? "./dist/index.mjs" : "./dist/index.cjs",
        yomni: {
          id: "example.plugin",
          apiVersion: 1,
          runtime: "node",
          manifest: "./yomni-manifest.json",
        },
        dependencies: options.dependencies,
        devDependencies: options.devDependencies,
      }),
      "yomni-manifest.json": JSON.stringify({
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
    const checked = relative(temporary, root);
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
  it.each(["commonjs", "module"] as const)(
    "reports a missing %s production dependency outside the host tree",
    (type) =>
      fixture(
        {
          type,
          outsideHost: true,
          dependencies: { "better-sqlite3": "13.0.3" },
          source:
            'import Database from "better-sqlite3";export const kind=typeof Database;export const activate=async()=>({});',
        },
        async (root) => {
          await buildPlugin(root);
          const worker = join(root, "load-worker.cjs");
          await build({
            entryPoints: [resolve("tests/fixtures/plugin-load-worker.ts")],
            outfile: worker,
            platform: "node",
            format: "cjs",
            bundle: true,
            logLevel: "silent",
          });
          const env: NodeJS.ProcessEnv = {
            ...process.env,
            ELECTRON_RUN_AS_NODE: "1",
          };
          delete env.NODE_PATH;
          const output = await promisify(execFile)(
            process.execPath,
            [
              "--no-global-search-paths",
              worker,
              join(
                root,
                type === "module" ? "dist/index.mjs" : "dist/index.cjs",
              ),
              type,
            ],
            { cwd: root, env, windowsHide: true },
          );
          expect(JSON.parse(output.stdout)).toMatchObject({
            loaded: false,
            code:
              type === "module" ? "ERR_MODULE_NOT_FOUND" : "MODULE_NOT_FOUND",
            message: expect.stringContaining("better-sqlite3"),
          });
        },
      ),
  );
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
