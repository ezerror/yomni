import {
  lstat,
  readFile,
  readdir,
  realpath,
  rm,
  unlink,
} from "node:fs/promises";
import { join, resolve, relative, isAbsolute, sep } from "node:path";

// These dependencies publish JavaScript source maps beside the emitted code.
// Keep all declarations and maps that a package manifest names as files.
const bundledSourceMapPackages = new Set([
  "@anthropic-ai/sdk",
  "@earendil-works/pi-ai",
  "@earendil-works/pi-coding-agent",
  "@earendil-works/pi-mcp",
  "@earendil-works/pi-schema",
  "@earendil-works/pi-tui",
  "@google/genai",
  "@modelcontextprotocol/sdk",
  "chromium-bidi",
  "jimp",
  "lru-cache",
  "openai",
  "pdfjs-dist",
  "protobufjs",
  "puppeteer-core",
  "web-streams-polyfill",
]);

function manifestTargets(value) {
  if (typeof value === "string") {
    const target = value.replace(/^\.\//, "");
    const pattern = target
      .split("*")
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*");
    return [new RegExp(`^${pattern}$`)];
  }
  if (!value || typeof value !== "object") return [];
  return Object.values(value).flatMap(manifestTargets);
}

async function pruneBundledSourceMaps(root) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const packageTargets = new Map();
  for (const entry of entries) {
    if (!entry.isFile() || !/\.[cm]?js\.map$/.test(entry.name)) continue;
    const parts = relative(root, entry.parentPath).split(sep);
    const modules = parts.lastIndexOf("node_modules");
    if (modules < 0 || !parts[modules + 1]) continue;
    const packageEnd = modules + (parts[modules + 1].startsWith("@") ? 3 : 2);
    const name = parts.slice(modules + 1, packageEnd).join("/");
    if (!bundledSourceMapPackages.has(name)) continue;

    const dependency = join(root, ...parts.slice(0, packageEnd));
    if (!packageTargets.has(dependency)) {
      const pkg = JSON.parse(
        await readFile(join(dependency, "package.json"), "utf8"),
      );
      packageTargets.set(
        dependency,
        pkg.name === name
          ? manifestTargets([
              pkg.exports,
              pkg.imports,
              pkg.main,
              pkg.module,
              pkg.browser,
              pkg["react-native"],
              pkg.bin,
              pkg.types,
              pkg.typings,
              pkg.unpkg,
              pkg.jsdelivr,
            ])
          : null,
      );
    }
    const mapPath = [...parts.slice(packageEnd), entry.name].join("/");
    const protectedTargets = packageTargets.get(dependency);
    if (
      !protectedTargets ||
      protectedTargets.some((target) => target.test(mapPath))
    )
      continue;

    const script = await readFile(
      join(entry.parentPath, entry.name.slice(0, -4)),
      "utf8",
    ).catch((error) => {
      if (error.code === "ENOENT" || error.code === "EISDIR") return "";
      throw error;
    });
    const mappingUrl = /\/\/[#@][ \t]*sourceMappingURL=(\S+)\s*$/.exec(
      script,
    )?.[1];
    if (mappingUrl === entry.name || mappingUrl === `./${entry.name}`)
      await unlink(join(entry.parentPath, entry.name));
  }
}

async function pruneBundledSqlite(root, target) {
  if (!/^win32-(x64|arm64)$/.test(target)) return;
  const sqlite = join(root, "history-search", "node_modules", "better-sqlite3");
  const actual = await realpath(sqlite).catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (actual !== sqlite) return;
  const prebuilds = join(sqlite, "prebuilds");
  const prebuildDir = await lstat(prebuilds).catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!prebuildDir?.isDirectory()) return;
  const entries = await readdir(prebuilds, { withFileTypes: true }).catch(
    (error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  if (
    !entries.some((entry) => entry.isFile() && entry.name === `${target}.node`)
  )
    return;
  for (const entry of entries)
    if (
      entry.isFile() &&
      /^(win32|darwin|linux|linuxmusl)-(x64|arm64)\.node$/.test(entry.name) &&
      entry.name !== `${target}.node`
    )
      await unlink(join(prebuilds, entry.name));
  await rm(join(sqlite, "binding.gyp"), { force: true });
  for (const name of ["deps", "src"]) {
    const path = join(sqlite, name);
    const actual = await realpath(path).catch((error) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (actual === path) await rm(path, { recursive: true, force: true });
  }
}

/** Trim only already materialized production plugin copies, before archiving. */
export async function pruneBundledPluginRuntime(root, target) {
  root = resolve(root);
  if (!root.split(sep).includes("staging"))
    throw new Error("Runtime pruning requires a staging directory");
  const actual = await realpath(root);
  if (!(await lstat(root)).isDirectory() || relative(root, actual))
    throw new Error("Invalid bundled plugin staging directory");
  await pruneBundledSourceMaps(actual);
  await pruneBundledSqlite(actual, target);
}

/** Only staging runtime files are removed; native binaries and licenses remain. */
export async function pruneRuntime(root) {
  root = resolve(root);
  if (!root.split(sep).includes("staging"))
    throw new Error("Runtime pruning requires a staging directory");
  async function remove(path) {
    const inside = relative(root, resolve(path));
    if (!inside || inside.startsWith("..") || isAbsolute(inside))
      throw new Error("Unsafe runtime prune");
    await rm(path, { recursive: true, force: true });
  }
  async function walk(path) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const target = join(path, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        // Built-in packages can resolve this exact, byte-matched distribution
        // from the common runtime, including its source and types exports.
        if (path === root && entry.name === "zod") continue;
        if (
          ["test", "tests", "__tests__", "typings", ".github"].includes(
            entry.name,
          )
        )
          await remove(target);
        else await walk(target);
      } else if (/\.map$|\.d\.(ts|mts|cts)$/.test(entry.name))
        await remove(target);
    }
  }
  await walk(root);
  // Electron is supplied by the packaged executable, including its built-in API.
  // Offline staging may copy the development package's second runtime binary.
  await remove(join(root, "electron"));
  for (const name of ["node-pty", "better-sqlite3"])
    for (const directory of ["deps", "src", "third_party", "scripts"])
      await remove(join(root, name, directory));
  for (const name of ["node-pty", "better-sqlite3"]) {
    const prebuilds = join(root, name, "prebuilds");
    for (const directory of await readdir(prebuilds).catch(() => []))
      if (
        ![
          `${process.platform}-${process.arch}`,
          `${process.platform}-${process.arch}.node`,
        ].includes(directory)
      )
        await remove(join(prebuilds, directory));
  }
  if (process.platform === "win32") {
    const binaries = join(
      root,
      "node-pty",
      "prebuilds",
      `win32-${process.arch}`,
    );
    for (const entry of await readdir(binaries, { withFileTypes: true }).catch(
      (error) => {
        if (error.code === "ENOENT") return [];
        throw error;
      },
    ))
      if (entry.isFile() && entry.name.endsWith(".pdb"))
        await unlink(join(binaries, entry.name));
  }
}
