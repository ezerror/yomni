import { pluginSourcesRoot } from "../tools/workspace-paths.mjs";
import { unpackBundledPlugins } from "../apps/desktop/src/main/plugins/bundled-plugin-packages";
import { readFile, readdir, stat, mkdtemp, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { parsePluginManifest } from "@modera/plugin-host";

const pluginsRoot = pluginSourcesRoot;
const packageRoot = resolve("core/plugin-packages");

async function pluginDirectories(): Promise<string[]> {
  const entries = await readdir(pluginsRoot, { withFileTypes: true });
  return entries
    .filter(
      (entry) => entry.isDirectory() && /^(?:plugin|pal)-/.test(entry.name),
    )
    .map((entry) => entry.name)
    .sort();
}

/** Every file under `directory`, relative to it. */
async function filesUnder(directory: string, prefix = ""): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory())
      found.push(...(await filesUnder(join(directory, entry.name), relative)));
    else found.push(relative);
  }
  return found;
}

it("ships exactly the immutable plugin artifacts selected by the lockfile", async () => {
  const lock = JSON.parse(
    await readFile(join(packageRoot, "lock.json"), "utf8"),
  );
  const cache = await mkdtemp(
    join(tmpdir(), "modera-plugin-package-inventory-"),
  );
  try {
    const bundled = await unpackBundledPlugins(packageRoot, cache, "0.1.0");
    const directories = (await readdir(bundled, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(directories).toEqual(
      lock.plugins
        .map((plugin: { directory: string }) => plugin.directory)
        .sort(),
    );
    for (const plugin of lock.plugins) {
      const root = join(bundled, plugin.directory);
      const manifest = parsePluginManifest(
        JSON.parse(await readFile(join(root, "plugin.json"), "utf8")),
      );
      expect(manifest.id).toBe(plugin.id);
      expect(manifest.version).toBe(plugin.version);
      await expect(stat(join(root, manifest.main))).resolves.toBeTruthy();
      await expect(stat(join(root, "src"))).rejects.toThrow();
    }
  } finally {
    await rm(cache, { recursive: true, force: true });
  }
});

it("keeps independent plugin sources and their vendored build dependencies outside the host", async () => {
  const directories = await pluginDirectories();
  expect(directories.length).toBeGreaterThan(0);

  for (const name of directories) {
    const root = join(pluginsRoot, name);
    const manifest = parsePluginManifest(
      JSON.parse(await readFile(join(root, "plugin.json"), "utf8")),
    );
    // The directory name is the short id; the manifest carries the namespaced one.
    expect(manifest.id).toBe(`modera.${name.slice(7)}`);
    // Identity, entry and build script: the same three files any plugin needs.
    expect(manifest.main).toBe("dist/index.cjs");
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    expect(pkg.name).toBe(`@modera-plugin/${name.slice(7)}`);
    if (pkg.scripts.build === "node tools/build.mjs") {
      expect(
        await readFile(join(root, "tools/build.mjs"), "utf8"),
        name,
      ).toContain('from "@modera/plugin-build"');
    } else {
      expect(pkg.scripts.build, name).toMatch(
        /(?:^|&&\s*)modera-plugin-build \.$/,
      );
    }
    expect(pkg.devDependencies["@modera/plugin-build"]).toMatch(
      /^file:vendor\/modera-plugin-build-.*\.tgz$/,
    );
  }
});

it("declares every tool once, and only under the plugin that implements it", async () => {
  const owners = new Map<string, string>();
  for (const name of await pluginDirectories()) {
    const manifest = parsePluginManifest(
      JSON.parse(
        await readFile(join(pluginsRoot, name, "plugin.json"), "utf8"),
      ),
    );
    const ids = (manifest.tools ?? []).map((tool) => tool.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      // A tool id belongs to exactly one plugin; two owners would make the
      // model's tool list depend on load order.
      expect(owners.get(id)).toBeUndefined();
      owners.set(id, name);
    }
    // Declared permissions are what gates activation, so a tool must not ask
    // for more than the plugin holds.
    for (const tool of manifest.tools ?? [])
      for (const permission of tool.requiredPermissions)
        expect(manifest.permissions).toContain(permission);
  }
  expect(owners.size).toBeGreaterThan(0);
});

it("keeps the manifest as the only source of tool metadata", async () => {
  for (const name of await pluginDirectories()) {
    const root = join(pluginsRoot, name);
    for (const relative of await filesUnder(join(root, "src"))) {
      if (!/\.tsx?$/.test(relative)) continue;
      const text = await readFile(join(root, "src", relative), "utf8");
      // `plugin.json` declares tools; code supplies behaviour. A second
      // declaration in code would silently drift from what the host lists.
      expect(text, `${name}/src/${relative}`).not.toMatch(
        /export const manifest\b/,
      );
      expect(text, `${name}/src/${relative}`).not.toMatch(
        /\binputSchema\s*:\s*\{/,
      );
    }
  }
});

it("points every declared frontend at an entry produced by the independent build", async () => {
  for (const name of await pluginDirectories()) {
    const root = join(pluginsRoot, name);
    const manifest = parsePluginManifest(
      JSON.parse(await readFile(join(root, "plugin.json"), "utf8")),
    );
    for (const [frontend, definition] of Object.entries(
      manifest.frontends ?? {},
    )) {
      // Frontend sources live in `ui/`; the declared root is the build output
      // the host serves, so it is `dist/` and never committed.
      expect(definition.root, `${name}:${frontend}`).toMatch(/^dist\//);
      const entry = join(root, definition.root, definition.entry);
      await expect(stat(entry), `${name}:${frontend}`).resolves.toBeTruthy();
      const html = await readFile(entry, "utf8");
      for (const match of html.matchAll(/<script[^>]+src="([^"]+)"/g)) {
        const script = join(dirname(entry), match[1]!);
        // Either hand-written, or a .tsx the build compiles into dist/ui.
        const written = await stat(script).then(
          () => true,
          () => false,
        );
        expect(
          written,
          `${name}:${frontend}: ${match[1]} is missing from the built frontend`,
        ).toBe(true);
      }
    }
  }
});
