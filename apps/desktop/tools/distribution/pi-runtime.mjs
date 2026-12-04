import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { build } from "esbuild";
import ts from "typescript";

const coding = "@earendil-works/pi-coding-agent";
const ai = "@earendil-works/pi-ai";
// The upstream bundled runtime loads these files from a real filesystem.
const runtimePackages = new Set([
  coding,
  ai,
  "jiti",
  "quickjs-wasi",
  "@silvia-odwyer/photon-node",
]);
const optionalPackages = [
  "kerberos",
  "bufferutil",
  "utf-8-validate",
  "supports-color",
];

function dependencyName(path) {
  const parts = path.split(sep);
  const start = parts.lastIndexOf("node_modules") + 1;
  return parts
    .slice(start, start + (parts[start].startsWith("@") ? 2 : 1))
    .join("/");
}

function inside(root, path) {
  const local = relative(root, path);
  return !isAbsolute(local) && local !== ".." && !local.startsWith(".." + sep);
}

// Follow the declarations of the public SDKs with NodeNext package resolution.
// Limit lookups to this product's dependency tree, including during repo-local builds.
function sdkTypes(files, directories, roots) {
  const options = {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    target: ts.ScriptTarget.ESNext,
    types: [],
    noLib: true,
    noEmit: true,
    skipLibCheck: true,
    resolveJsonModule: true,
  };
  const host = ts.createCompilerHost(options);
  host.fileExists = (path) => files.has(resolve(path));
  host.directoryExists = (path) => directories.has(resolve(path));
  const program = ts.createProgram(roots, options, host);
  return program
    .getSourceFiles()
    .map((source) => resolve(source.fileName))
    .filter((file) => files.has(file));
}

async function buildPiAi(modules, entries, destination) {
  const source = join(modules, ai, "dist");
  // Keep every public subpath and the original relative path for dynamic OAuth
  // and provider imports. Only npm dependencies are folded into shared chunks.
  const result = await build({
    absWorkingDir: modules,
    entryPoints: entries,
    bundle: true,
    splitting: true,
    treeShaking: false,
    platform: "node",
    format: "esm",
    target: "node22",
    outbase: source,
    outdir: join(destination, ai, "dist"),
    chunkNames: "yomni-dependencies/[hash]",
    legalComments: "inline",
    banner: {
      js: 'import {createRequire as __yomniRequire} from "node:module"; const require=__yomniRequire(import.meta.url);',
    },
    external: optionalPackages,
    metafile: true,
    write: false,
    plugins: [
      {
        name: "preserve-pi-module-paths",
        setup(builder) {
          builder.onResolve({ filter: /^\./ }, (args) => {
            if (inside(source, args.importer))
              return { path: args.path, external: true };
          });
        },
      },
    ],
  });
  if (
    Object.keys(result.metafile.inputs).some(
      (input) => !inside(modules, resolve(modules, input)),
    )
  )
    throw new Error(
      "Pi distribution resolved a dependency outside the packaged plugin",
    );
  return result.outputFiles;
}

/** Prepare the pinned upstream Node distribution directly in a materialized product. */
export async function compactPiRuntime(pluginDirectory) {
  const modules = join(resolve(pluginDirectory), "node_modules");
  const exists = async (path) =>
    lstat(path).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
  if (!(await exists(modules))) return;
  if (
    !(await lstat(pluginDirectory)).isDirectory() ||
    !(await lstat(modules)).isDirectory()
  )
    throw new Error("Pi distribution requires materialized directories");
  if (await exists(join(modules, ai, "dist", "yomni-dependencies"))) return;
  for (const name of [coding, ai]) {
    const manifest = JSON.parse(
      await readFile(join(modules, name, "package.json"), "utf8"),
    );
    if (manifest.name !== name || manifest.version !== "1.5.2") return;
  }

  const files = new Set(),
    directories = new Set([modules]);
  for (const entry of await readdir(modules, {
    recursive: true,
    withFileTypes: true,
  })) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isDirectory()) directories.add(path);
    else if (entry.isFile()) files.add(path);
    else throw new Error("Pi distribution requires regular package files");
  }
  const originals = [...files];
  const kept = new Set(
    originals.filter((path) => {
      const name = dependencyName(path);
      return (
        runtimePackages.has(name) ||
        optionalPackages.includes(name) ||
        /^(?:licen[cs]es?|copying|notices?|copyright|third[-_. ]party|authors)(?:$|[._ -])/i.test(
          basename(path),
        )
      );
    }),
  );
  const declarations = originals.filter((path) => {
    const name = dependencyName(path);
    return (name === ai || name === coding) && /\.d\.[cm]?ts$/.test(path);
  });
  for (const path of sdkTypes(files, directories, declarations)) {
    kept.add(path);
    for (let dir = dirname(path); dir !== modules; dir = dirname(dir)) {
      const manifest = join(dir, "package.json");
      if (files.has(manifest)) kept.add(manifest);
    }
  }

  const stage = await mkdtemp(join(dirname(modules), ".pi-distribution-"));
  const replacement = join(stage, "node_modules"),
    previous = join(stage, "original");
  let saved = false;
  try {
    const sdkPath = join(modules, coding, "dist", "index.js");
    const aiDist = join(modules, ai, "dist");
    const entries = originals.filter(
      (path) => inside(aiDist, path) && path.endsWith(".js"),
    );
    const built = await buildPiAi(modules, entries, replacement);
    kept.delete(sdkPath);
    for (const path of entries) kept.delete(path);
    const items = [...kept].map((path) => ({
      source: path,
      target: join(replacement, relative(modules, path)),
    }));
    const targets = [
      ...items.map((item) => item.target),
      ...built.map((file) => file.path),
      join(replacement, relative(modules, sdkPath)),
    ];
    for (const parent of new Set(targets.map(dirname)))
      await mkdir(parent, { recursive: true });
    await mkdir(join(replacement, ai, "dist", "yomni-dependencies"), {
      recursive: true,
    });
    for (let i = 0; i < items.length; i += 32)
      await Promise.all(
        items
          .slice(i, i + 32)
          .map((item) => copyFile(item.source, item.target)),
      );
    await Promise.all(built.map((file) => writeFile(file.path, file.contents)));
    await writeFile(
      join(replacement, relative(modules, sdkPath)),
      'export * from "./bundle/index.js";\n',
    );
    await rename(modules, previous);
    saved = true;
    await rename(replacement, modules);
    saved = false;
  } finally {
    if (saved) await rename(previous, modules);
    await rm(stage, { recursive: true, force: true, maxRetries: 3 });
  }
}
