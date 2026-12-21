#!/usr/bin/env node
import { frontendRaw } from "./frontend-raw.mjs";
import { realpathSync } from "node:fs";
/** Compiles plugin-owned sources; runtime dependencies resolve from its pnpm tree. */
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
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
import { buildCandidateFrontends } from "./candidate-frontends.mjs";

const repoRoot = process.cwd(); // Display paths only; never used to resolve build inputs.

/** The plugin entry is a fixed convention so every plugin builds the same way. */
const entryFile = "src/index.ts";

import { readPluginDescription } from "./package-description.mjs";
const { parsePluginPackage } = createRequire(import.meta.url)(
  "./package-parser.cjs",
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
  const pkg = JSON.parse(files["package.json"] ?? "null");
  const { manifest } = parsePluginPackage(
    pkg,
    JSON.parse(files[pkg.yomni.manifest.replace(/^\.\//, "")] ?? "null"),
  );
  const frontends = await buildCandidateFrontends(files, manifest);
  if (!manifest.main)
    return {
      "package.json": files["package.json"],
      [pkg.yomni.manifest.replace(/^\.\//, "")]:
        files[pkg.yomni.manifest.replace(/^\.\//, "")],
      ...frontends,
    };
  resolveEntry("/candidate", manifest.main);
  const runtimeDependencies = Object.keys({
    ...pkg?.dependencies,
    ...pkg?.optionalDependencies,
    ...pkg?.peerDependencies,
  });
  const declared = new Set(runtimeDependencies);
  const sdkName = ["@yomni/plugin-sdk"].find(
    (name) =>
      declared.has(name) || Object.hasOwn(pkg.devDependencies ?? {}, name),
  );
  const result = await build({
    ...(sdkName
      ? {
          stdin: {
            contents: `import * as implementation from "./src/index.ts"; export * from "./src/index.ts"; import { __bindPluginModule } from ${JSON.stringify(sdkName)}; const bound = __bindPluginModule(implementation); export const activate = bound.activate; export const deactivate = bound.deactivate;`,
            sourcefile: "yomni-candidate-entry.ts",
            loader: "ts",
          },
        }
      : { entryPoints: ["src/index.ts"] }),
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
            // Only snapshot modules are constrained to the in-memory tree.
            // This trusted SDK asset ships with the compiler and is bundled
            // into each candidate, so no global owner or host module is used.
            if (args.path === sdkName)
              return {
                path: fileURLToPath(
                  new URL("./candidate-sdk.mjs", import.meta.url),
                ),
              };
            if (
              /^@yomni\/plugin-sdk\/(?:agent|tool-provider|agent-support-provider|plugin-catalog)$/.test(
                args.path,
              )
            )
              return {
                path: fileURLToPath(
                  new URL(
                    `./candidate-${args.path.split("/").at(-1)}.mjs`,
                    import.meta.url,
                  ),
                ),
              };
            if (args.namespace === "file") return;
            if (args.kind !== "entry-point" && isBuiltin(args.path))
              return { path: args.path, external: true };
            if (args.kind !== "entry-point" && !args.path.startsWith(".")) {
              if (
                declared.has(
                  args.path.startsWith("@")
                    ? args.path.split("/").slice(0, 2).join("/")
                    : args.path.split("/")[0],
                )
              )
                return { path: args.path, external: true };
              return {
                errors: [
                  {
                    text: `Candidate dependency must be declared in package.json: ${args.path}`,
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
  assertResolvableAtRuntime(result, declared);
  const output = await transform(result.outputFiles[0].text, {
    format: "cjs",
    target: "node22",
  });
  return {
    "package.json": files["package.json"],
    [pkg.yomni.manifest.replace(/^\.\//, "")]:
      files[pkg.yomni.manifest.replace(/^\.\//, "")],
    [manifest.main.replace(/^\.\//, "")]:
      manifest.main.endsWith(".cjs") ||
      (manifest.main.endsWith(".js") && pkg.type === "commonjs")
        ? output.code
        : result.outputFiles[0].text,
    ...frontends,
  };
}

/** Rejects `main` values that escape the plugin directory. */
function resolveEntry(root, main) {
  if (!/^\.?\/?dist\/.+\.(?:js|mjs|cjs)$/.test(main))
    throw new Error("Plugin entry must be compiled JavaScript inside dist");
  const target = resolve(root, main);
  const inside = relative(join(root, "dist"), target);
  if (inside.startsWith("..") || isAbsolute(inside))
    throw new Error("Plugin entry must stay inside its directory");
  return target;
}

/**
 * Everything left external in the output has to be a Node builtin or a module
 * declared production dependency. Resolution uses the plugin's installation tree.
 * Optional dependencies are exempt: the library that asks for them copes when
 * they are missing.
 */
function assertResolvableAtRuntime(result, declared) {
  const output = Object.values(result.metafile.outputs)[0];
  const unexpected = (output?.imports ?? [])
    .filter((item) => item.external && !isBuiltin(item.path))
    .map((item) => item.path)
    .filter(
      (path) =>
        !declared.has(
          path.startsWith("@")
            ? path.split("/").slice(0, 2).join("/")
            : path.split("/")[0],
        ),
    );
  if (unexpected.length)
    throw new Error(
      `Build left ${[...new Set(unexpected)].join(", ")} unresolved at runtime. ` +
        "Declare runtime dependencies in this plugin package.json; the host does not supply modules.",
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
 * and makes the shippable artifact exactly `package.json + Yomni declaration` + `dist/`.
 *
 * A plugin that ships a frontend already built (or hand-written) points `root`
 * at `ui/` itself; then there is nothing to mirror and only `.tsx` needs
 * compiling, in place.
 */
async function buildFrontend(
  root,
  manifest,
  dependencyCheck,
  aliases,
  runtimeDependencies,
) {
  const written = [];
  // A host renderer injects CSS into its scoped DOM. Resolve nested @imports
  // before turning it into text; a blob module has no stylesheet base URL.
  const hostStyles = {
    name: "host-renderer-styles",
    setup(builder) {
      builder.onLoad({ filter: /\.css$/, namespace: "file" }, async (args) => {
        const css = await build({
          entryPoints: [args.path],
          bundle: true,
          write: false,
          conditions: ["style"],
          minify: true,
          metafile: true,
          logLevel: "silent",
          plugins: [moduleAliases],
          loader: Object.fromEntries(
            [".ttf", ".woff", ".woff2", ".otf", ".png", ".jpg", ".svg"].map(
              (ext) => [ext, "dataurl"],
            ),
          ),
        });
        return {
          // An explicit inline import lets a lazy surface own injection
          // and ordering. Ordinary imports keep the existing auto-mount.
          contents: args.suffix === "?inline"
            ? `export default ${JSON.stringify(css.outputFiles[0].text)};`
            : `const css = ${JSON.stringify(css.outputFiles[0].text)}; __yomniModuleStyles.push(css); export default css;`,
          loader: "js",
          watchFiles: Object.keys(css.metafile.inputs).map((path) =>
            resolve(path),
          ),
        };
      });
    },
  };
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
  const sourceEntries = await readdir(source, { withFileTypes: true }).catch(
    (error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  for (const entry of sourceEntries) {
    if (!entry.isFile() || !entry.name.endsWith(".worker.ts")) continue;
    const outfile = join(root, "dist", entry.name.replace(/\.ts$/, ".cjs"));
    await mkdir(dirname(outfile), { recursive: true });
    const worker = await build({
      entryPoints: [join(source, entry.name)],
      outfile,
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node22",
      plugins: [dependencyCheck],
      external: [...runtimeDependencies],
      metafile: true,
      tsconfigRaw: { compilerOptions: { target: "ES2022" } },
      logLevel: "silent",
    });
    assertResolvableAtRuntime(worker, new Set(runtimeDependencies));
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
  const names = async (specifier) => {
    const module = await import(
      pathToFileURL(
        specifier.startsWith("@yomni/ui")
          ? join(
              dirname(pluginRequire.resolve("@yomni/ui/styles.css")),
              specifier === "@yomni/ui"
                ? "index.js"
                : `${specifier.slice("@yomni/ui/".length)}.js`,
            )
          : pluginRequire.resolve(specifier),
      ).href
    );
    // Node may expose CommonJS APIs only on the default export object.
    const value = module.default;
    return [
      ...new Set([
        ...Object.keys(module),
        ...(value && (typeof value === "object" || typeof value === "function")
          ? Object.keys(value)
          : []),
      ]),
    ].filter((name) => name !== "default" && /^[A-Za-z_$][\w$]*$/.test(name));
  };
  const reactExports = hostEntries.size ? await names("react") : [];
  const uiExports = hostEntries.size ? await names("@yomni/ui") : [];
  const toolUiExports = hostEntries.size
    ? await names("@yomni/ui/tool-execution")
    : [];
  const markdownExports = hostEntries.size
    ? await names("@yomni/ui/markdown")
    : [];
  const sharedUiEntries = new Map([["@yomni/ui", uiExports]]);
  if (hostEntries.size) {
    const uiDirectory = dirname(pluginRequire.resolve("@yomni/ui/styles.css"));
    const uiPackage = JSON.parse(
      await readFile(join(uiDirectory, "package.json"), "utf8").catch(
        (error) => {
          if (error.code !== "ENOENT") throw error;
          return readFile(join(uiDirectory, "../package.json"), "utf8");
        },
      ),
    );
    for (const [path, target] of Object.entries(uiPackage.exports ?? {})) {
      if (
        path === "." ||
        !target ||
        typeof target !== "object" ||
        !target.import?.endsWith(".js")
      )
        continue;
      const specifier = `@yomni/ui/${path.slice(2)}`;
      const exports = await names(specifier);
      // Public component entry points share exactly the same host namespace.
      // Auxiliary bundles with their own exports retain their existing build path.
      if (exports.every((name) => uiExports.includes(name)))
        sharedUiEntries.set(specifier, exports);
    }
  }
  let runtimeExports = {};
  if (hostEntries.size) {
    try {
      runtimeExports = JSON.parse(await readFile(pluginRequire.resolve("@yomni/ui-runtime/exports.json"), "utf8"));
    } catch { /* A plugin that does not use the optional shared renderer needs no runtime package. */ }
  }
  const moduleContext = {
    name: "frontend-module-context",
    setup(builder) {
      builder.onResolve({ filter: /application(?:\.[cm]?js)?$/ }, args => {
        if (args.path === "@yomni/plugin-sdk/application" ||
          (/^[.]/.test(args.path) && /(?:plugin-sdk[\\/]|application-clients|application-react-context)/.test(args.importer)))
          return { path: "application", namespace: "frontend-platform" };
      });
      builder.onLoad({ filter: /.*/, namespace: "frontend-platform" }, () => ({
        contents: "export function applicationPlatform() { return __yomniModulePlatform; }",
        loader: "js",
      }));
      builder.onResolve({ filter: /^(react-dom|react-i18next|i18next|@yomni\/ui-runtime(?:\/(?:theme|preference-storage))?)$/ }, args => ({ path: args.path, namespace: "frontend-shared" }));
      builder.onLoad({ filter: /.*/, namespace: "frontend-shared" }, async args => {
        const runtimeEntry = args.path.split("/").at(-1);
        const [field, exports] = args.path === "react-dom" ? ["reactDom", await names("react-dom")]
          : args.path === "react-i18next" ? ["reactI18next", await names("react-i18next")]
          : args.path === "i18next" ? ["i18next", await names("i18next")]
          : [runtimeEntry === "theme" ? "uiRuntime.theme" : runtimeEntry === "preference-storage" ? "uiRuntime.preferenceStorage" : "uiRuntime", runtimeExports[args.path === "@yomni/ui-runtime" ? "index" : runtimeEntry] ?? []];
        if (!exports.length && args.path.startsWith("@yomni/ui-runtime"))
          throw new Error("Build @yomni/ui-runtime before compiling UI contributions");
        return {
          contents: `const shared = globalThis.__yomniTrustedRenderer.${field}; export default shared; ${exports.map(name => `export const ${name} = shared.${name};`).join(" ")}`,
          loader: "js",
        };
      });
    },
  };
  const hostImports = {
    name: "trusted-host-react-imports",
    setup(builder) {
      builder.onResolve(
        {
          filter: /^(react(?:\/jsx-runtime)?|@yomni\/ui(?:\/[a-z][a-z0-9-]*(?:\.css)?)?)$/,
        },
        (args) =>
          // A default import owns its injection. Keep side-effect CSS and
          // modules targeting older runtimes completely self-contained.
          (args.path === "@yomni/ui/host-styles.css" &&
            (manifest.requiresHost?.["yomni.ui.workbench.hostRenderer"] ?? 0) >= 4) ||
          sharedUiEntries.has(args.path) ||
          [
            "react",
            "react/jsx-runtime",
            "@yomni/ui/tool-execution",
            "@yomni/ui/markdown",
            "@yomni/ui/markdown.css",
          ].includes(args.path)
            ? { path: args.path, namespace: "host-react" }
            : undefined,
      );
      builder.onLoad({ filter: /.*/, namespace: "host-react" }, (args) => ({
        contents:
          args.path === "react/jsx-runtime"
            ? `const React = globalThis.__yomniTrustedRenderer.react; export const Fragment = React.Fragment; export function jsx(type, props, key) { return React.createElement(type, key === undefined ? props : { ...props, key }); } export const jsxs = jsx;`
            : args.path === "react"
            ? `const React = globalThis.__yomniTrustedRenderer.react; export default React; ${reactExports.map((name) => `export const ${name} = React.${name};`).join(" ")}`
            : args.path === "@yomni/ui/host-styles.css"
              ? `export default globalThis.__yomniTrustedRenderer.uiStylesCss;`
            : args.path === "@yomni/ui/markdown.css"
              ? `export default globalThis.__yomniTrustedRenderer.uiMarkdownCss;`
              : args.path === "@yomni/ui/markdown"
                ? `const UI = globalThis.__yomniTrustedRenderer.uiMarkdown; ${markdownExports.map((name) => `export const ${name} = UI.${name};`).join(" ")}`
                : args.path === "@yomni/ui/tool-execution"
                  ? `const UI = globalThis.__yomniTrustedRenderer.uiToolExecution; ${toolUiExports.map((name) => `export const ${name} = UI.${name};`).join(" ")}`
                  : sharedUiEntries
                      .get(args.path)
                      .map(
                        (name) =>
                          `export const ${name} = /* @__PURE__ */ (() => globalThis.__yomniTrustedRenderer.uiFull.${name})();`,
                      )
                      .join(" "),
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
    const frontendEntries = await readdir(from, { withFileTypes: true });
    const sourceNames = new Set(frontendEntries.map((entry) => entry.name));
    for (const entry of frontendEntries) {
      if (!entry.isFile() || !/\.[jt]sx?$/.test(entry.name)) continue;
      const stem = entry.name.replace(/\.[jt]sx?$/, "");
      // Existing generated JS must not compete with its TS/TSX source.
      if (
        entry.name.endsWith(".js") &&
        [".ts", ".tsx", ".jsx"].some((ext) => sourceNames.has(stem + ext))
      )
        continue;
      // Hand-written final JS must never be overwritten with its own bundle.
      // JS using npm imports is compiled from ui/ into a declared dist/ root.
      if (inPlace && entry.name.endsWith(".js")) continue;
      const outfile = join(directory, stem + ".js");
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
      const compiled = await build({
        entryPoints: [join(from, entry.name)],
        outfile,
        allowOverwrite: inPlace,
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
          ".svg": "dataurl",
          ".png": "dataurl",
          ".jpg": "dataurl",
          ".jpeg": "dataurl",
          ".webp": "dataurl",
          ".gif": "dataurl",
        },
        assetNames: "assets/[name]-[hash]",
        format: "iife",
        ...(hostModule ? { globalName: "__yomniFrontendExports", write: false } : {}),
        jsx: "automatic",
        tsconfigRaw: {
          compilerOptions: { jsx: "react-jsx" },
        },
        minify: true,
        plugins: hostModule
          ? [
              frontendRaw(moduleAliases),
              moduleAliases,
              dependencyCheck,
              moduleContext,
              hostImports,
              hostStyles,
            ]
          : [frontendRaw(moduleAliases), moduleAliases, dependencyCheck, reactSingleton],
        define: { "process.env.NODE_ENV": '"production"' },
        logLevel: "silent",
      });
      if (hostModule) {
        for (const output of compiled.outputFiles) {
          await mkdir(dirname(output.path), { recursive: true });
          if (output.path !== outfile) {
            await writeFile(output.path, output.contents);
            continue;
          }
          const source = output.text;
          // The emitted bundle includes only the public imports left after tree shaking.
          const imports = new Set(source.match(/__yomniTrustedRenderer\.[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?/g));
          await writeFile(output.path,
            `// yomni-shared-imports-v1 ${[...imports].join(" ")}\nexport function createYomniFrontendModule(__yomniModulePlatform) {\nconst __yomniModuleStyles = [];\n${source}\nreturn { ...__yomniFrontendExports, __yomniModuleStyles };\n}\n`);
        }
      }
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
    if (/^(?:ts|js)config(?:\.[^.]+)?\.json$/.test(entry.name)) continue;
    if (/\.(?:tsx?|jsx)$/.test(entry.name)) {
      if (!prefix) wanted.add(name.replace(/\.(?:tsx?|jsx)$/, ".js"));
      continue;
    }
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
  const description = await readPluginDescription(root);
  if (description.manifest.bundle) {
    const required = description.rawDeclaration.requiresHost ??= {};
    if ((required["yomni.plugins.bundle"] ?? 0) < 1) {
      required["yomni.plugins.bundle"] = 1;
      description.metadataChanged = true;
    }
  }
  if (Object.keys(description.manifest.hostRenderers ?? {}).length) {
    const required = description.rawDeclaration.requiresHost ??= {};
    if ((required["yomni.ui.workbench.hostRenderer"] ?? 0) < 2) {
      required["yomni.ui.workbench.hostRenderer"] = 2;
      description.metadataChanged = true;
    }
  }
  if (description.metadataChanged)
    await writeFile(
      description.declarationPath,
      `${JSON.stringify(description.rawDeclaration, null, 2)}\n`,
    );
  const { manifest } = description;
  const outfile = manifest.main ? resolveEntry(root, manifest.main) : undefined;
  let pkg;
  try {
    pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const runtimeDependencies = Object.keys({
    ...pkg?.dependencies,
    ...pkg?.optionalDependencies,
    ...pkg?.peerDependencies,
  });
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

  if (outfile) {
    const entry = join(root, entryFile);
    await mkdir(dirname(outfile), { recursive: true });
    let result;
    try {
      result = await build({
        ...(declared.has("@yomni/plugin-sdk")
          ? {
              stdin: {
                contents: `import * as implementation from ${JSON.stringify(entry)}; export * from ${JSON.stringify(entry)}; import { __bindPluginModule } from ${JSON.stringify("@yomni/plugin-sdk")}; const bound = __bindPluginModule(implementation); export const activate = bound.activate; export const deactivate = bound.deactivate;`,
                resolveDir: root,
                sourcefile: "yomni-plugin-entry.ts",
                loader: "ts",
              },
            }
          : { entryPoints: [entry] }),
        outfile,
        write: false,
        bundle: true,
        platform: "node",
        format: "esm",
        target: "node22",
        // Yomni's identity binding belongs to this activation's entry, not a
        // cached SDK module shared across separately loaded plugin instances.
        external: runtimeDependencies.filter(
          (name) => !["@yomni/plugin-sdk"].includes(name),
        ),
        metafile: true,
        plugins: [dependencyCheck],
        tsconfigRaw: {
          compilerOptions: { target: "ES2022", jsx: "react-jsx" },
        },
        logLevel: "silent",
      });
    } catch (cause) {
      throw new Error(explainFailure(root, cause));
    }
    assertResolvableAtRuntime(result, new Set(runtimeDependencies));
    const exported = Object.values(result.metafile.outputs).flatMap(
      (output) => output.exports,
    );
    if (!exported.includes("activate"))
      throw new Error("Plugin must export activate()");
    // Inspect exports without execution, then emit the explicit package format.
    const commonjs = await transform(result.outputFiles[0].text, {
      format: "cjs",
      target: "node22",
    });
    await writeFile(
      outfile,
      manifest.main.endsWith(".cjs") ||
        (manifest.main.endsWith(".js") && pkg.type === "commonjs")
        ? commonjs.code
        : result.outputFiles[0].text,
    );
  }

  let frontend = [];
  try {
    frontend = await buildFrontend(
      root,
      manifest,
      dependencyCheck,
      pkg?.yomniBuild?.frontendAliases,
      runtimeDependencies,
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
      await readPluginDescription(directory);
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
        "  → Install at the workspace root for monorepo packages, or in the external plugin directory.",
        "  → Pure JavaScript dependencies are bundled into dist automatically.",
        "  → Native or binary packages cannot be bundled; declare them as plugin production dependencies.",
      );
      continue;
    }
    const native = /No loader is configured for "\.node" files: (.+)$/.exec(
      text,
    );
    if (native) {
      lines.push(
        `${name}: a native module cannot be bundled into a plugin (${native[1]}).`,
        "  → Declare it in this plugin package.json production dependencies.",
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
      const destination = output ?? (frontend[0] ? dirname(frontend[0]) : target);
      const name = relative(repoRoot, destination).split(sep).join("/") || ".";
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
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
)
  await main();
