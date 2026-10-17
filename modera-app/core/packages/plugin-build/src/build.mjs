#!/usr/bin/env node
import { frontendRaw } from "./frontend-raw.mjs";
/**
 * Builds one plugin directory into a loadable plugin package.
 *
 * A plugin directory is shaped exactly like a third-party plugin:
 *
 *   <plugin>/plugin.json      identity, entry, permissions (hand written)
 *   <plugin>/src/index.ts     exports activate(), optional deactivate()
 *   <plugin>/src/*.worker.ts  background workers, compiled into dist/
 *   <plugin>/ui/              frontend sources (html, css, tsx)
 *   <plugin>/dist/index.cjs   entry the host loads at runtime
 *   <plugin>/dist/*.worker.cjs
 *   <plugin>/dist/ui/         frontend the host serves (declared as root)
 *
 * Sources stay in `src/` and `ui/`; everything the host reads at runtime is
 * under `dist/`, so the shippable artifact is `plugin.json` + `dist/` +
 * and the source tree never holds build output.
 *
 * The host never imports plugin source. It scans a plugins root, reads
 * plugin.json and requires the compiled entry.
 *
 * Dependencies: pure JavaScript packages are bundled into the entry, so a
 * plugin carries its own copy and version conflicts cannot happen. Native or
 * binary-shipping packages cannot be bundled and must be provided by the host;
 * they are listed in host-modules.json.
 */
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { readFileSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import {
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
  posix,
} from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build, transform } from "esbuild";
import { frontendAliases } from "./frontend-aliases.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = process.cwd(); // Display paths only; never used to resolve build inputs.

const hostModulesFile = join(here, "host-modules.json");

/** Modules the host resolves at runtime. Everything else is bundled. */
export const hostProvided = JSON.parse(
  readFileSync(hostModulesFile, "utf8"),
).modules.map((entry) => entry.name);

/**
 * Optional dependencies of bundled libraries, such as the native accelerators
 * `ws` looks for. They stay external and are usually absent: the dependent
 * library already handles the missing module, so their absence is not a build
 * error. Without this list a plugin pulling in `puppeteer-core` would fail to
 * build over three modules nobody ever installs.
 */
export const optionalProvided = JSON.parse(
  readFileSync(hostModulesFile, "utf8"),
).optional.map((entry) => entry.name);

/** The plugin entry is a fixed convention so every plugin builds the same way. */
const entryFile = "src/index.ts";

const { parsePluginManifest } = createRequire(import.meta.url)(
  "./manifest.cjs",
);

/** In-memory candidate compilation. No candidate scripts or filesystem imports. */
export async function buildCandidate(sources) {
  const files = Object.fromEntries(Object.entries(sources));
  if (
    Object.keys(files).length > 512 ||
    Object.values(files).some((value) => typeof value !== "string") ||
    Object.values(files).reduce(
      (size, text) => size + Buffer.byteLength(text),
      0,
    ) >
      8 * 1024 * 1024
  )
    throw new Error("Candidate source limits exceeded");
  for (const path of Object.keys(files))
    if (
      path.startsWith("/") ||
      /[\\:\x00]/.test(path) ||
      path.split("/").some((part) => !part || part === "." || part === "..")
    )
      throw new Error("Invalid candidate source path");
  const manifest = parsePluginManifest(
    JSON.parse(files["plugin.json"] ?? "null"),
  );
  resolveEntry("/candidate", manifest.main);
  if (
    manifest.frontends ||
    Object.keys(files).some((path) => path.endsWith(".worker.ts"))
  )
    throw new Error(
      "Candidate compiler currently supports backend plugins without frontends or workers",
    );
  const pkg = JSON.parse(files["package.json"] ?? "{}");
  const declared = new Set(
    Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies }),
  );
  const result = await build({
    entryPoints: ["src/index.ts"],
    write: false,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    metafile: true,
    logLevel: "silent",
    tsconfigRaw: {},
    plugins: [
      {
        name: "candidate-snapshot",
        setup(builder) {
          builder.onResolve({ filter: /.*/ }, (args) => {
            if (args.kind !== "entry-point" && isBuiltin(args.path))
              return { path: args.path, external: true };
            if (args.kind !== "entry-point" && !args.path.startsWith(".")) {
              if (hostProvided.includes(args.path) && declared.has(args.path))
                return { path: args.path, external: true };
              return {
                errors: [
                  {
                    text: `Candidate dependency must be vendored as source or explicitly host-provided: ${args.path}`,
                  },
                ],
              };
            }
            const path =
              args.kind === "entry-point"
                ? args.path
                : posix.join(posix.dirname(args.importer), args.path);
            if (path.startsWith("../") || path.startsWith("/"))
              return {
                errors: [{ text: "Candidate import escapes snapshot" }],
              };
            const found = [
              path,
              `${path}.ts`,
              `${path}.js`,
              `${path}.json`,
              `${path}/index.ts`,
              `${path}/index.js`,
            ].find((name) => Object.hasOwn(files, name));
            return found
              ? { path: found, namespace: "candidate" }
              : { errors: [{ text: `Candidate source not found: ${path}` }] };
          });
          builder.onLoad({ filter: /.*/, namespace: "candidate" }, (args) => ({
            contents: files[args.path],
            loader: args.path.endsWith(".json") ? "json" : "ts",
          }));
        },
      },
    ],
  });
  if (
    !Object.values(result.metafile.outputs).some((output) =>
      output.exports.includes("activate"),
    )
  )
    throw new Error("Plugin must export activate()");
  assertResolvableAtRuntime(result);
  const output = await transform(result.outputFiles[0].text, {
    format: "cjs",
    target: "node22",
  });
  return { "plugin.json": files["plugin.json"], [manifest.main]: output.code };
}

async function readManifest(root) {
  const manifestPath = join(root, "plugin.json");
  const raw = await readFile(manifestPath, "utf8");
  if (raw.length > 256_000) throw new Error("Plugin manifest too large");
  return parsePluginManifest(JSON.parse(raw));
}

/** Rejects `main` values that escape the plugin directory. */
function resolveEntry(root, main) {
  if (!main.startsWith("dist/") || !main.endsWith(".cjs"))
    throw new Error("Plugin entry must be a compiled .cjs file");
  const target = resolve(root, main);
  const inside = relative(join(root, "dist"), target);
  if (inside.startsWith("..") || isAbsolute(inside))
    throw new Error("Plugin entry must stay inside its directory");
  return target;
}

/**
 * Everything left external in the output has to be a Node builtin or a module
 * the host provides. Anything else would fail at require time inside the app.
 * Optional dependencies are exempt: the library that asks for them copes when
 * they are missing.
 */
function assertResolvableAtRuntime(result) {
  const tolerated = [...hostProvided, ...optionalProvided];
  const output = Object.values(result.metafile.outputs)[0];
  const unexpected = (output?.imports ?? [])
    .filter((item) => item.external && !isBuiltin(item.path))
    .map((item) => item.path)
    .filter((path) => !tolerated.includes(path));
  if (unexpected.length)
    throw new Error(
      `Build left ${[...new Set(unexpected)].join(", ")} unresolved at runtime. ` +
        "Pure JavaScript dependencies are bundled automatically; a native module must be " +
        "listed in tools/plugin-build/host-modules.json and provided by the host.",
    );
}

/**
 * Compiles the parts of a plugin that are not plain JavaScript.
 *
 * Node-side workers are emitted into `dist/` next to the entry, so everything
 * the host loads at runtime lives under one directory. A frontend's declared
 * `root` is where the host serves it from, and `ui/` is where its sources
 * live: static files are mirrored across and `.tsx` entries are compiled into
 * a browser bundle. That keeps the plugin's source tree free of build output
 * and makes the shippable artifact exactly `plugin.json` + `dist/`.
 *
 * A plugin that ships a frontend already built (or hand-written) points `root`
 * at `ui/` itself; then there is nothing to mirror and only `.tsx` needs
 * compiling, in place.
 */
async function buildFrontend(root, manifest, dependencyCheck, aliases) {
  const written = [];
  const moduleAliases = frontendAliases(root, aliases);
  // Linked UI packages can have their own node_modules. Resolve React from the
  // plugin package so the renderer and every component share one hook dispatcher.
  const pluginRequire = createRequire(join(root, "package.json"));
  const reactSingleton = {
    name: "plugin-frontend-react-singleton",
    setup(builder) {
      builder.onResolve({ filter: /^react(?:-dom)?(?:\/.*)?$/ }, (args) => ({
        path: pluginRequire.resolve(args.path),
      }));
    },
  };
  const source = join(root, "src");
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".worker.ts")) continue;
    const outfile = join(root, "dist", entry.name.replace(/\.ts$/, ".cjs"));
    await mkdir(dirname(outfile), { recursive: true });
    const worker = await build({
      // Electron workers do not reliably add NODE_PATH to CommonJS lookup paths.
      // Keep plugin-local modules first, then explicitly append the host's fallback paths.
      banner: {
        js: 'if (process.env.NODE_PATH) module.paths.push(...process.env.NODE_PATH.split(require("node:path").delimiter).filter(Boolean));',
      },
      entryPoints: [join(source, entry.name)],
      outfile,
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node22",
      plugins: [dependencyCheck],
      external: [...hostProvided, ...optionalProvided],
      metafile: true,
      tsconfigRaw: { compilerOptions: { target: "ES2022" } },
      logLevel: "silent",
    });
    assertResolvableAtRuntime(worker);
    written.push(outfile);
  }
  const frontendRoots = new Set(
    [
      ...Object.values(manifest.frontends ?? {}),
      ...Object.values(manifest.hostRenderers ?? {}),
    ].map((frontend) => frontend.root),
  );
  const hostEntries = new Set(
    Object.values(manifest.hostRenderers ?? {}).map((renderer) =>
      `${renderer.root}/${renderer.entry}`.replaceAll("\\", "/"),
    ),
  );
  const names = async (specifier) =>
    Object.keys(
      await import(
        pathToFileURL(
          specifier.startsWith("@modera/ui")
            ? join(
                dirname(pluginRequire.resolve("@modera/ui/styles.css")),
                specifier === "@modera/ui"
                  ? "index.js"
                  : `${specifier.slice("@modera/ui/".length)}.js`,
              )
            : pluginRequire.resolve(specifier),
        ).href
      ),
    ).filter((name) => name !== "default" && /^[A-Za-z_$][\w$]*$/.test(name));
  const reactExports = hostEntries.size ? await names("react") : [];
  const uiExports = hostEntries.size ? await names("@modera/ui") : [];
  const toolUiExports = hostEntries.size
    ? await names("@modera/ui/tool-execution")
    : [];
  const markdownExports = hostEntries.size
    ? await names("@modera/ui/markdown")
    : [];
  const hostImports = {
    name: "trusted-host-react-imports",
    setup(builder) {
      builder.onResolve(
        {
          filter:
            /^(react|@modera\/ui(?:\/(?:tool-execution|markdown(?:\.css)?))?)$/,
        },
        (args) => ({ path: args.path, namespace: "host-react" }),
      );
      builder.onLoad({ filter: /.*/, namespace: "host-react" }, (args) => ({
        contents:
          args.path === "react"
            ? `const React = globalThis.__moderaTrustedRenderer.react; export default React; ${reactExports.map((name) => `export const ${name} = React.${name};`).join(" ")}`
            : args.path === "@modera/ui/markdown.css"
              ? `export default globalThis.__moderaTrustedRenderer.uiMarkdownCss;`
              : args.path === "@modera/ui/markdown"
                ? `const UI = globalThis.__moderaTrustedRenderer.uiMarkdown; ${markdownExports.map((name) => `export const ${name} = UI.${name};`).join(" ")}`
                : args.path === "@modera/ui/tool-execution"
                  ? `const UI = globalThis.__moderaTrustedRenderer.uiToolExecution; ${toolUiExports.map((name) => `export const ${name} = UI.${name};`).join(" ")}`
                  : `const UI = globalThis.__moderaTrustedRenderer.uiFull; ${uiExports.map((name) => `export const ${name} = UI.${name};`).join(" ")}`,
        loader: "js",
      }));
    },
  };
  const sourceRoot = join(root, "ui");
  for (const relativeRoot of frontendRoots) {
    const directory = resolve(root, relativeRoot);
    const inside = relative(root, directory);
    if (
      isAbsolute(inside) ||
      inside.startsWith("..") ||
      (!inside.startsWith("dist" + sep) && inside !== "ui")
    )
      throw new Error("Frontend output must be ui or a directory inside dist");
    // A plugin whose frontend is already final (hand-written, or compiled by
    // its own tooling) points `root` at its sources; then there is no copy.
    const inPlace = resolve(directory) === resolve(sourceRoot);
    const from = inPlace ? directory : sourceRoot;
    try {
      await readdir(from);
    } catch {
      continue;
    }
    if (!inPlace) await mirrorTree(from, directory);
    for (const entry of await readdir(from, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".tsx")) continue;
      const outfile = join(directory, entry.name.replace(/\.tsx$/, ".js"));
      const hostModule = hostEntries.has(
        relative(root, outfile).replaceAll("\\", "/"),
      );
      // Host-only roots expose declared renderer entries, not standalone component bundles.
      if (
        !hostModule &&
        !Object.values(manifest.frontends ?? {}).some(
          (frontend) => frontend.root === relativeRoot,
        )
      ) {
        if (!inPlace) await rm(outfile, { force: true });
        continue;
      }
      await build({
        entryPoints: [join(from, entry.name)],
        outfile,
        bundle: true,
        platform: "browser",
        // Preserve package-local fonts in frontend CSS without requiring data:
        // fonts or widening the isolated surface's self-only CSP.
        loader: {
          ...(hostModule ? { ".css": "text" } : {}),
          ".ttf": "file",
          ".woff": "file",
          ".woff2": "file",
          ".otf": "file",
        },
        assetNames: "assets/[name]-[hash]",
        format: hostModule ? "esm" : "iife",
        jsx: hostModule ? "transform" : "automatic",
        ...(hostModule
          ? { jsxFactory: "React.createElement", jsxFragment: "React.Fragment" }
          : {}),
        tsconfigRaw: {
          compilerOptions: { jsx: hostModule ? "react" : "react-jsx" },
        },
        minify: true,
        plugins: hostModule
          ? [frontendRaw(), moduleAliases, dependencyCheck, hostImports]
          : [frontendRaw(), moduleAliases, dependencyCheck, reactSingleton],
        define: { "process.env.NODE_ENV": '"production"' },
        logLevel: "silent",
      });
      written.push(outfile);
    }
  }
  return written;
}

/**
 * Mirrors a frontend source tree into the directory the host serves.
 *
 * Copying over the existing tree rather than replacing it keeps a build from
 * rewriting every unchanged file, and outputs whose source has gone are
 * removed so a deleted page cannot linger in the published package. Anything
 * in the root without a source in `ui/` counts as stale: the root is the
 * build's output, and mirroring only happens for a plugin that keeps its
 * frontend sources in `ui/`. A plugin whose own tooling produces the root
 * declares it and has no `ui/`, so nothing is mirrored and nothing is pruned.
 */
async function mirrorTree(from, to) {
  const wanted = new Set();
  await copyInto(from, to, "", wanted);
  await pruneInto(to, "", wanted);
}

/**
 * Copies everything servable and records what the output directory should
 * contain. `.ts`/`.tsx` is never served: `.tsx` is compiled into the browser
 * bundle, so its compiled name is what has to survive pruning, while `.ts` is
 * bundled into the plugin entry and has no output here.
 */
async function copyInto(from, to, prefix, wanted) {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    const source = join(from, entry.name);
    if (entry.isDirectory()) {
      await copyInto(source, join(to, entry.name), name, wanted);
      continue;
    }
    if (!entry.isFile()) continue;
    if (/\.tsx$/.test(entry.name)) {
      wanted.add(name.replace(/\.tsx$/, ".js"));
      continue;
    }
    if (/\.ts$/.test(entry.name)) continue;
    wanted.add(name);
    await copyFile(source, join(to, entry.name));
  }
}

/** Removes outputs with no source left, then any directory that emptied. */
async function pruneInto(directory, prefix, wanted) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      await pruneInto(join(directory, entry.name), name, wanted);
      continue;
    }
    if (entry.isFile() && !wanted.has(name))
      await rm(join(directory, entry.name), { force: true });
  }
  if (prefix && !(await readdir(directory)).length)
    await rm(directory, { recursive: true, force: true });
}

/**
 * Builds a single plugin directory. Returns the manifest and the written entry.
 */
export async function buildPlugin(directory) {
  const root = resolve(directory);
  const manifest = await readManifest(root);
  const outfile = resolveEntry(root, manifest.main);
  let pkg;
  try {
    pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const declared = new Set(
    Object.keys({
      ...pkg?.dependencies,
      ...pkg?.devDependencies,
      ...pkg?.peerDependencies,
      ...pkg?.optionalDependencies,
    }),
  );
  const dependencyCheck = {
    name: "declared-plugin-dependencies",
    setup(builder) {
      builder.onResolve({ filter: /^[^./\\]/ }, (args) => {
        if (
          !pkg ||
          !args.importer ||
          isBuiltin(args.path) ||
          isAbsolute(args.path)
        )
          return;
        const inside = relative(root, args.importer);
        if (
          inside.startsWith("..") ||
          isAbsolute(inside) ||
          inside.split(sep).includes("node_modules")
        )
          return;
        const name = args.path.startsWith("@")
          ? args.path.split("/").slice(0, 2).join("/")
          : args.path.split("/")[0];
        if (!declared.has(name))
          return {
            errors: [
              {
                text: `Undeclared dependency "${name}" in plugin package.json`,
              },
            ],
          };
      });
    },
  };

  const entry = join(root, entryFile);
  await mkdir(dirname(outfile), { recursive: true });
  let result;
  try {
    result = await build({
      entryPoints: [entry],
      outfile,
      write: false,
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      external: [...hostProvided, ...optionalProvided],
      metafile: true,
      plugins: [dependencyCheck],
      tsconfigRaw: { compilerOptions: { target: "ES2022", jsx: "react-jsx" } },
      logLevel: "silent",
    });
  } catch (cause) {
    throw new Error(explainFailure(root, cause));
  }
  assertResolvableAtRuntime(result);
  const exported = Object.values(result.metafile.outputs).flatMap(
    (output) => output.exports,
  );
  if (!exported.includes("activate"))
    throw new Error("Plugin must export activate()");
  // Inspect ESM exports statically, then emit the CJS format the host loads.
  const commonjs = await transform(result.outputFiles[0].text, {
    format: "cjs",
    target: "node22",
  });
  await writeFile(outfile, commonjs.code);

  let frontend = [];
  try {
    frontend = await buildFrontend(
      root,
      manifest,
      dependencyCheck,
      pkg?.palBuild?.frontendAliases,
    );
  } catch (cause) {
    throw new Error(explainFailure(root, cause));
  }

  // Build never executes plugin code. Activation belongs to host-side tests.

  return { manifest, output: outfile, frontend };
}

/** Every immediate subdirectory of `<repo>/plugins` that carries a manifest. */
export async function discoverPlugins(root) {
  const entries = await readdir(root, { withFileTypes: true });
  const found = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const directory = join(root, entry.name);
    try {
      await readFile(join(directory, "plugin.json"), "utf8");
      found.push(directory);
    } catch {
      /* Not a plugin directory. */
    }
  }
  return found;
}

/** Turns esbuild's messages into something a plugin author can act on. */
function explainFailure(directory, cause) {
  const name = relative(repoRoot, directory).split(sep).join("/");
  const errors = Array.isArray(cause?.errors) ? cause.errors : [];
  const lines = [];
  for (const error of errors) {
    const text = String(error.text ?? cause.message);
    const unresolved = /^Could not resolve "(.+)"$/.exec(text);
    if (unresolved) {
      lines.push(
        `${name}: cannot find dependency "${unresolved[1]}".`,
        `  → Declare it in ${name}/package.json, then install it in that directory.`,
        "  → A plugin carries its own dependencies; the repository root does not install them.",
        "  → Pure JavaScript dependencies are bundled into dist automatically.",
        "  → Native or binary packages cannot be bundled; see tools/plugin-build/host-modules.json.",
      );
      continue;
    }
    const native = /No loader is configured for "\.node" files: (.+)$/.exec(
      text,
    );
    if (native) {
      lines.push(
        `${name}: a native module cannot be bundled into a plugin (${native[1]}).`,
        "  → If the host already provides it, list it in tools/plugin-build/host-modules.json.",
        "  → Otherwise use a pure JavaScript dependency, or ship the prebuilt binary",
        "    inside the plugin directory and load it by absolute path.",
      );
      continue;
    }
    lines.push(`${name}: ${text}`);
  }
  return lines.length
    ? lines.join("\n")
    : `${name}: ${cause?.message ?? cause}`;
}

async function main() {
  const args = process.argv.slice(2).map((value) => resolve(value));
  const targets = args.length ? args : [process.cwd()];
  if (!targets.length) {
    process.stdout.write("No plugins to build.\n");
    return;
  }
  let failed = false;
  for (const target of targets) {
    try {
      const { manifest, output, frontend } = await buildPlugin(target);
      const name = relative(repoRoot, output).split(sep).join("/");
      process.stdout.write(
        `built ${manifest.id}@${manifest.version} -> ${name}` +
          (frontend.length ? ` (+${frontend.length} frontend files)\n` : "\n"),
      );
    } catch (cause) {
      failed = true;
      process.stderr.write(`\n${cause?.message ?? cause}\n`);
    }
  }
  if (failed) process.exitCode = 1;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
)
  await main();
