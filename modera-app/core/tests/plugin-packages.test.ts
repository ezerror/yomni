import { pluginPath } from "../tools/workspace-paths.mjs";
import { readFile, readdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { parsePluginManifest } from "@modera/plugin-host";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
const pluginsRoot = pluginPath("");

/** The plugins that ship with the application. */
const shipped = [
  "browser",
  "canvas",
  "database",
  "default-agent",
  "luca-stage",
  "evolution",
  "file-manager",
  "genshin-theme",
  "glass-theme",
  "git",
  "instructions",
  "interaction",
  "kanban",
  "lsp",
  "memory",
  "notifications",
  "openers",
  "scheduler",
  "search",
  "starlight-theme",
  "subagents",
  "terminal",
  "todo",
  "usage",
  "voice-input",
  "websearch",
  "filesystem",
];

async function pluginDirectories(): Promise<string[]> {
  const entries = await readdir(pluginsRoot, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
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

it("ships every first-party plugin as a directory shaped like a third-party one", async () => {
  const directories = await pluginDirectories();
  expect(directories).toEqual([...shipped].sort());

  for (const name of directories) {
    const root = join(pluginsRoot, name);
    const manifest = parsePluginManifest(
      JSON.parse(await readFile(join(root, "plugin.json"), "utf8")),
    );
    // The directory name is the short id; the manifest carries the namespaced one.
    expect(manifest.id).toBe(`modera.${name}`);
    // Identity, entry and build script: the same three files any plugin needs.
    expect(manifest.main).toBe("dist/index.cjs");
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    expect(pkg.name).toBe(`@modera-plugin/${name}`);
    expect(pkg.scripts.build, name).toMatch(
      /(?:^|&&\s*)modera-plugin-build \.$/,
    );
    expect(pkg.devDependencies["@modera/plugin-build"]).toBe("0.1.0");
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

it("points every declared frontend at sources the build will produce", async () => {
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
      const entry = join(root, "ui", definition.entry);
      await expect(stat(entry), `${name}:${frontend}`).resolves.toBeTruthy();
      const html = await readFile(entry, "utf8");
      for (const match of html.matchAll(/<script[^>]+src="([^"]+)"/g)) {
        const script = join(root, "ui", match[1]!);
        const source = script.replace(/\.js$/, ".tsx");
        // Either hand-written, or a .tsx the build compiles into dist/ui.
        const written = await stat(script).then(
          () => true,
          () => false,
        );
        const compilable = await stat(source).then(
          () => true,
          () => false,
        );
        expect(
          written || compilable,
          `${name}: ui/${match[1]} has neither a source nor a hand-written file`,
        ).toBe(true);
      }
    }
  }
});
