import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createPackage } from "@electron/asar";
import { build } from "esbuild";
import { expect, it } from "vitest";
import {
  parseBundledPluginLayout,
  productPluginRoot,
} from "../src/main/plugins/product-plugin-root";
import { writePluginPackage } from "./fixtures/plugin-package";

async function fixture(run: (path: string) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "yomni-product-")));
  try {
    await run(root);
  } finally {
    const remove = process.versions.electron
      ? (
          createRequire(import.meta.url)(
            "original-fs",
          ) as typeof import("node:fs")
        ).promises.rm
      : rm;
    await remove(root, { recursive: true, force: true });
  }
}

async function runArchiveProbe(
  root: string,
  plugins: string,
  external: string,
) {
  const program = join(root, "archive-probe.cjs");
  await build({
    entryPoints: [
      fileURLToPath(
        new URL("./fixtures/product-archive-probe.ts", import.meta.url),
      ),
    ],
    outfile: program,
    bundle: true,
    platform: "node",
    format: "cjs",
    packages: "external",
    tsconfig: fileURLToPath(new URL("../tsconfig.json", import.meta.url)),
  });
  // Electron keeps the opened archive file locked until the process exits.
  const result = await promisify(execFile)(
    process.execPath,
    [program, plugins, external],
    { windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } },
  );
  return JSON.parse(result.stdout);
}

function lockEntry(directory: string) {
  const digest = "a".repeat(64);
  return {
    directory,
    id: `test.${directory}`,
    version: "0.1.0",
    package: `${directory}.yomni.tgz`,
    packageName: `fixture-test-${directory}`,
    sha256: digest,
    generation: digest,
    platform: process.platform,
    arch: process.arch,
    modules: process.versions.modules,
    source: { repository: "test", commit: "test", dirty: false },
  };
}

async function writePlugin(root: string, directory: string) {
  const path = join(root, directory);
  await writePluginPackage(path, {
    id: `test.${directory}`,
    name: directory,
    version: "0.1.0",
    main: "index.cjs",
  });
  await writeFile(join(path, "index.cjs"), "exports.activate = () => ({});");
  return path;
}

it.runIf(Boolean(process.versions.electron))(
  "discovers only lock-selected product paths beside ordinary external plugins",
  async () =>
    fixture(async (root) => {
      const plugins = join(root, "plugins");
      const staging = join(root, "archive-staging");
      const archive = join(root, "plugins.asar");
      const external = join(root, "external");
      const physicalPath = await writePlugin(plugins, "physical");
      const stagedPlugin = await writePlugin(staging, "archived");
      const archivedPath = join(archive, "archived");
      await writePluginPackage(stagedPlugin, {
        id: "test.archived",
        name: "archived",
        version: "0.1.0",
        main: "index.cjs",
        frontends: { panel: { root: "ui", entry: "index.html" } },
      });
      await mkdir(join(stagedPlugin, "ui"));
      await writeFile(
        join(stagedPlugin, "ui/index.html"),
        "<main>Panel</main>",
      );
      await writePlugin(plugins, "archived");
      await writePlugin(plugins, "unlisted");
      await writePlugin(staging, "other");
      await createPackage(staging, archive);
      await writePlugin(external, "ordinary");
      await writeFile(
        join(plugins, "lock.json"),
        JSON.stringify({
          format: 2,
          plugins: [lockEntry("physical"), lockEntry("archived")],
        }),
      );
      await writeFile(
        join(plugins, "layout.json"),
        JSON.stringify({ format: 1, archived: ["archived"] }),
      );

      const { shipped, sources, errors, frontend } = await runArchiveProbe(
        root,
        plugins,
        external,
      );
      expect(shipped).toMatchObject([
        ["test.archived", { directory: archivedPath, archive: true }],
        ["test.physical", { directory: physicalPath, archive: false }],
      ]);
      expect(errors).toEqual([]);
      expect(sources).toEqual([
        ["test.archived", archivedPath],
        ["test.physical", physicalPath],
        ["test.ordinary", join(external, "ordinary")],
      ]);
      expect(frontend).toEqual({
        mime: "text/html",
        html: "<main>Panel</main>",
      });
    }),
);

it("keeps loading the loose lock without a layout manifest", async () => {
  await fixture(async (root) => {
    const plugins = join(root, "plugins");
    const physicalPath = await writePlugin(plugins, "physical");
    await writeFile(
      join(plugins, "lock.json"),
      JSON.stringify({ format: 2, plugins: [lockEntry("physical")] }),
    );
    expect([...(await productPluginRoot(plugins, "0.1.0"))]).toMatchObject([
      ["test.physical", { directory: physicalPath, archive: false }],
    ]);
  });
});

it.each([
  { format: 1, archived: ["physical", "physical"] },
  { format: 1, archived: ["Physical"] },
  { format: 1, archived: ["../physical"] },
  { format: 1, archived: ["unlisted"] },
  { format: 1, archived: ["physical"], archive: "other.asar" },
  { format: 2, archived: ["physical"] },
])("rejects an invalid layout %j", (layout) => {
  expect(() => parseBundledPluginLayout(layout, ["physical"])).toThrow();
});
