import ts from "typescript";
import { readPluginManifest } from "./fixtures/plugin-package";
import { pluginPath, pluginSourcesRoot } from "../tools/workspace-paths.mjs";
import { unpackBundledPlugins } from "../src/main/plugins/bundled-plugin-packages";
import { existsSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "vitest";
import { parsePluginManifest } from "@yomni/plugin-host";

const pluginsRoot = pluginSourcesRoot;
const packageRoot = resolve("plugin-packages");

async function pluginDirectories(): Promise<string[]> {
  const entries = await readdir(pluginsRoot, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    // Keep incomplete source packages visible, but skip leftover build directories.
    .filter((name) =>
      ["package.json", "yomni-manifest.json"].some((file) =>
        existsSync(join(pluginsRoot, name, file)),
      ),
    )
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
  // Revalidate the exact prepared lock tree instead of extracting a second full installation.
  const bundled = await unpackBundledPlugins(
    packageRoot,
    dirname(pluginPath()),
    "0.1.0",
  );
  expect(bundled).toBe(resolve(pluginPath()));
  const directories = (await readdir(bundled, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
    .map((entry) => entry.name)
    .sort();
  expect(directories).toEqual(
    lock.plugins
      .map((plugin: { directory: string }) => plugin.directory)
      .sort(),
  );
  for (const plugin of lock.plugins) {
    const root = join(bundled, plugin.directory);
    const manifest = parsePluginManifest(readPluginManifest(root));
    expect(manifest.id).toBe(plugin.id);
    expect(manifest.version).toBe(plugin.version);
    await expect(stat(join(root, manifest.main))).resolves.toBeTruthy();
    await expect(stat(join(root, "src"))).rejects.toThrow();
  }
}, 120000);

it("keeps plugin sources outside the host and uses the published workspace build package", async () => {
  const directories = await pluginDirectories();
  expect(directories.length).toBeGreaterThan(0);
  const compiler = JSON.parse(
    await readFile(resolve("../../packages/plugin-build/package.json"), "utf8"),
  );

  for (const name of directories) {
    const root = join(pluginsRoot, name);
    const manifest = parsePluginManifest(readPluginManifest(root));
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    expect(pkg.yomni.id).toBe(manifest.id);
    expect(pkg.name).toMatch(/^@yomni\/plugin-/);
    const runtime = manifest.bundle
      ? "bundle"
      : manifest.lightweight
        ? "frontend"
        : "node";
    expect(pkg.yomni.runtime, name).toBe(runtime);
    expect(manifest.main, name).toBe(
      runtime === "node" ? "./dist/index.cjs" : "",
    );
    if (pkg.scripts.build === "node tools/build.mjs") {
      expect(
        await readFile(join(root, "tools/build.mjs"), "utf8"),
        name,
      ).toContain('from "@yomni/plugin-build"');
    } else {
      expect(
        pkg.scripts.build.split(/\s*&&\s*/).map((step: string) => step.trim()),
        name,
      ).toContain("yomni-plugin-build .");
    }
    expect(pkg.devDependencies["@yomni/plugin-build"]).toBe(compiler.version);
  }
});

it("declares every tool once, and only under the plugin that implements it", async () => {
  const owners = new Map<string, string>();
  for (const name of await pluginDirectories()) {
    const manifest = parsePluginManifest(
      readPluginManifest(join(pluginsRoot, name)),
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

it("keeps published static tool metadata in the manifest while allowing runtime source catalogs", async () => {
  const duplicates: string[] = [];
  for (const name of await pluginDirectories()) {
    const root = join(pluginsRoot, name);
    const manifest = parsePluginManifest(readPluginManifest(root));
    if (!manifest.main) continue;
    const staticIds = new Set((manifest.tools ?? []).map((tool) => tool.id));
    for (const relative of await filesUnder(join(root, "src"))) {
      if (!/\.tsx?$/.test(relative)) continue;
      const text = await readFile(join(root, "src", relative), "utf8");
      const source = ts.createSourceFile(
        relative,
        text,
        ts.ScriptTarget.Latest,
        true,
        relative.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
      const visit = (node: ts.Node): void => {
        if (
          ts.isVariableStatement(node) &&
          node.modifiers?.some(
            (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
          )
        ) {
          for (const declaration of node.declarationList.declarations)
            if (
              ts.isIdentifier(declaration.name) &&
              declaration.name.text === "manifest" &&
              declaration.initializer &&
              ts.isObjectLiteralExpression(declaration.initializer)
            )
              duplicates.push(
                `${name}/src/${relative}: duplicate exported manifest`,
              );
        }
        if (ts.isObjectLiteralExpression(node)) {
          const properties = node.properties.filter(ts.isPropertyAssignment);
          const id = properties.find(
            (property) =>
              property.name &&
              (ts.isIdentifier(property.name) ||
                ts.isStringLiteral(property.name)) &&
              property.name.text === "id",
          );
          const schema = properties.find(
            (property) =>
              property.name &&
              (ts.isIdentifier(property.name) ||
                ts.isStringLiteral(property.name)) &&
              property.name.text === "inputSchema",
          );
          if (
            id &&
            ts.isStringLiteralLike(id.initializer) &&
            staticIds.has(id.initializer.text)
          )
            if (schema && ts.isObjectLiteralExpression(schema.initializer))
              duplicates.push(
                `${name}/src/${relative}: static tool ${id.initializer.text} duplicates its declared schema`,
              );
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
  }
  expect(duplicates).toEqual([]);
});

it("points every declared frontend at an entry produced by the independent build", async () => {
  for (const name of await pluginDirectories()) {
    const root = join(pluginsRoot, name);
    const manifest = parsePluginManifest(readPluginManifest(root));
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
