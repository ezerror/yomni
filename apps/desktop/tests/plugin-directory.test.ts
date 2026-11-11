import { writePluginPackage } from "./fixtures/plugin-package";
import { pluginPath } from "../tools/workspace-paths.mjs";
import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { scanPluginDirectories } from "../src/main/plugins/plugin-directory";
import { readPluginManifest } from "./fixtures/plugin-package";

/** Writes a plugin directory the way a third-party author would ship one. */
async function writePlugin(
  root: string,
  name: string,
  manifest: Record<string, unknown>,
) {
  const directory = join(root, name);
  await mkdir(directory, { recursive: true });
  await writePluginPackage(directory, manifest);
  await writeFile(
    join(directory, "index.cjs"),
    "exports.activate = async () => ({});\n",
  );
  return directory;
}

const manifest = (id: string) => ({
  apiVersion: 1,
  id,
  name: id,
  version: "0.1.0",
  main: "index.cjs",
  permissions: [],
});

async function roots(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "pal-plugins-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe("plugin directory scanning", () => {
  it("discovers every subdirectory that carries a manifest", async () => {
    await roots(async (root) => {
      await writePlugin(root, "alpha", manifest("test.alpha"));
      await writePlugin(root, "beta", manifest("test.beta"));
      await mkdir(join(root, "not-a-plugin"), { recursive: true });
      await writeFile(join(root, "loose.txt"), "ignored");

      const scan = await scanPluginDirectories([root]);
      expect(scan.errors).toEqual([]);
      expect(scan.sources.map((source) => source.manifest.id).sort()).toEqual([
        "test.alpha",
        "test.beta",
      ]);
      expect(scan.sources.every((source) => !("source" in source))).toBe(true);
    });
  });

  it("reports a broken plugin without failing the rest of the scan", async () => {
    await roots(async (root) => {
      await writePlugin(root, "good", manifest("test.good"));
      const broken = await writePlugin(root, "broken", manifest("test.broken"));
      await writeFile(join(broken, "pal-manifest.json"), "{ not json");

      const scan = await scanPluginDirectories([root]);
      expect(scan.sources.map((source) => source.manifest.id)).toEqual([
        "test.good",
      ]);
      expect(scan.errors).toHaveLength(1);
      expect(scan.errors[0]?.id).toBe("broken");
    });
  });

  it("rejects a duplicate plugin id across roots", async () => {
    await roots(async (root) => {
      const first = join(root, "first");
      const second = join(root, "second");
      await mkdir(first, { recursive: true });
      await mkdir(second, { recursive: true });
      await writePlugin(first, "dup", manifest("test.dup"));
      await writePlugin(second, "dup", manifest("test.dup"));

      const scan = await scanPluginDirectories([first, second]);
      expect(scan.sources).toHaveLength(1);
      expect(scan.errors).toHaveLength(1);
      expect(scan.errors[0]?.message).toContain("Duplicate plugin id");
    });
  });

  it("treats a missing plugins root as empty", async () => {
    const scan = await scanPluginDirectories([
      join(tmpdir(), "pal-absent-root"),
    ]);
    expect(scan).toEqual({ sources: [], errors: [] });
  });

  it.runIf(
    (process.env.YOMNI_INTEGRATION ?? process.env.PAL_INTEGRATION) === "1",
  )(
    "scans the repository plugins root and every shipped plugin loads",
    async () => {
      const repositoryPluginsRoot = pluginPath();
      const lock = JSON.parse(
        await readFile(resolve("plugin-packages/lock.json"), "utf8"),
      );
      const scan = await scanPluginDirectories([repositoryPluginsRoot]);
      expect(scan.errors).toEqual([]);
      expect(scan.sources.map((source) => source.manifest.id).sort()).toEqual(
        lock.plugins.map((plugin: { id: string }) => plugin.id).sort(),
      );
      const expectedFrontends = lock.plugins
        .flatMap((plugin: { id: string; directory: string }) =>
          Object.keys(
            readPluginManifest(join(repositoryPluginsRoot, plugin.directory))
              .frontends ?? {},
          ).map((name) => `${plugin.id}:${name}`),
        )
        .sort();
      const frontends: string[] = [];
      for (const source of scan.sources) {
        expect(typeof (await source.load()).activate).toBe("function");
        // A declared frontend must actually be readable through the host's asset
        // reader, which is the path the renderer uses.
        for (const [name, definition] of Object.entries(
          source.manifest.frontends ?? {},
        )) {
          const assets = await source.readFrontend!(name, definition.entry);
          expect(assets.mime, `${source.manifest.id}:${name}`).toBe(
            "text/html",
          );
          expect(assets.body.length).toBeGreaterThan(0);
          frontends.push(`${source.manifest.id}:${name}`);
        }
      }
      expect(frontends.sort()).toEqual(expectedFrontends);
      expect(frontends.length).toBeGreaterThan(0);
    },
    120_000,
  );
});
