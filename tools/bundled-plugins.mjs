import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  mkdir,
  readFile,
  writeFile,
  readdir,
  lstat,
  rename,
  rm,
} from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const app = join(workspace, "modera-app");
export const packageRoot = join(app, "core/plugin-packages");
const hostRequire = createRequire(join(app, "package.json"));
let api;
export async function packageApi() {
  if (!api) {
    const output = join(app, `artifacts/package-tools/api-${process.pid}.cjs`);
    await mkdir(dirname(output), { recursive: true });
    await hostRequire("esbuild").build({
      entryPoints: [
        join(
          app,
          "core/apps/desktop/src/main/plugins/bundled-plugin-packages.ts",
        ),
      ],
      outfile: output,
      bundle: true,
      platform: "node",
      format: "cjs",
      packages: "external",
      logLevel: "silent",
    });
    api = hostRequire(output);
  }
  return api;
}

export async function prepareBundledPlugins(
  ids,
  cache = join(app, "artifacts/bundled-plugins"),
) {
  const { unpackBundledPlugins } = await packageApi();
  const host = JSON.parse(await readFile(join(app, "package.json"), "utf8"));
  return unpackBundledPlugins(packageRoot, cache, host.version, ids);
}

/** Package already-built resources. Source directories and package scripts are never included. */
export async function syncBundledPlugin(directory, source) {
  const manifest = JSON.parse(
    await readFile(join(directory, "plugin.json"), "utf8"),
  );
  const name = manifest.id.replace(/^(?:modera|pal)\./, "");
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name) || !/^(?:modera|pal)\./.test(manifest.id))
    throw new Error("Invalid bundled plugin identity");
  const roots = new Set([
    "plugin.json",
    "dist",
    "LICENSE",
    "NOTICE",
    ...Object.values(manifest.frontends ?? {}).map((item) => item.root),
    ...Object.values(manifest.hostRenderers ?? {}).map((item) => item.root),
  ]);
  const files = Object.create(null);
  for (const path of roots) {
    if (
      typeof path !== "string" ||
      path
        .split("/")
        .some(
          (part) =>
            !/^[a-zA-Z0-9_.-]+$/.test(part) ||
            [".", "..", "src", "tests", "vendor", "node_modules"].includes(
              part,
            ),
        )
    )
      throw new Error(`Invalid bundled runtime resource root: ${path}`);
  }
  async function collect(path) {
    const stat = await lstat(join(directory, path)).catch((error) => {
      if (error.code !== "ENOENT" || !["LICENSE", "NOTICE"].includes(path))
        throw error;
    });
    if (!stat) return;
    if (stat.isSymbolicLink())
      throw new Error(`Package links are forbidden: ${path}`);
    if (stat.isDirectory())
      for (const name of (await readdir(join(directory, path))).sort())
        await collect(`${path}/${name}`);
    else if (stat.isFile())
      files[path] = (await readFile(join(directory, path))).toString("base64");
    else throw new Error(`Invalid resource: ${path}`);
  }
  for (const path of roots)
    if (
      ![...roots].some(
        (parent) => path !== parent && path.startsWith(parent + "/"),
      )
    )
      await collect(path);
  const bytes = gzipSync(
    JSON.stringify({
      format: 1,
      compatibility: {
        minHostVersion: "0.1.0",
        maxHostVersion: "0.2.0",
        platforms: ["any"],
      },
      files,
    }),
    { level: 9 },
  );
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const packageName = `${manifest.id}-${manifest.version}-${sha256.slice(0, 12)}.moderax`;
  await mkdir(packageRoot, { recursive: true });
  const lockfile = join(packageRoot, "lock.json");
  const lock = await readFile(lockfile, "utf8")
    .then(JSON.parse)
    .catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return { format: 1, plugins: [] };
    });
  const replaces = (item) => item.id === manifest.id ||
    (manifest.id === "pal.file-manager" && item.id === "modera.file-manager") ||
    (manifest.id === "pal.terminal" && item.id === "modera.terminal");
  const old = lock.plugins.find(replaces);
  const entry = {
    id: manifest.id,
    version: manifest.version,
    directory: name,
    package: packageName,
    sha256,
    source,
  };
  const next = {
    format: 1,
    plugins: [
      ...lock.plugins.filter((item) => !replaces(item)),
      entry,
    ].sort((a, b) => a.id.localeCompare(b.id)),
  };
  // Validate using the host decoder before updating the tracked inventory.
  const { decodePackage } = await importPackageDecoder();
  decodePackage(bytes);
  await writeFile(join(packageRoot, packageName), bytes);
  await writeFile(lockfile + ".tmp", JSON.stringify(next, null, 2) + "\n");
  await rename(lockfile + ".tmp", lockfile);
  if (old && old.package !== packageName)
    await rm(join(packageRoot, old.package));
  return entry;
}

async function importPackageDecoder() {
  const output = join(
    app,
    `artifacts/package-tools/decoder-${process.pid}.cjs`,
  );
  await mkdir(dirname(output), { recursive: true });
  await hostRequire("esbuild").build({
    entryPoints: [
      join(app, "core/apps/desktop/src/main/plugins/plugin-package.ts"),
    ],
    outfile: output,
    bundle: true,
    platform: "node",
    format: "cjs",
    packages: "external",
    logLevel: "silent",
  });
  delete hostRequire.cache?.[output];
  return hostRequire(output);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [command, ...names] = process.argv.slice(2);
  if (command === "verify") console.log(await prepareBundledPlugins());
  else if (command === "sync") {
    if (!names.length)
      throw new Error(
        "Usage: npm run sync:plugins -- <plugin-name> [...names]",
      );
    const { resolvePlugin } = await import("./plugin-dev.mjs");
    for (const name of names) {
      const directory = resolvePlugin(name, workspace);
      const npm = process.env.npm_execpath;
      if (!npm) throw new Error("Run through npm run sync:plugins");
      execFileSync(process.execPath, [npm, "run", "build"], {
        cwd: directory,
        stdio: "inherit",
        windowsHide: true,
      });
      const commit = execFileSync(
        "git",
        ["-C", directory, "rev-parse", "HEAD"],
        { encoding: "utf8" },
      ).trim();
      const dirty = !!execFileSync(
        "git",
        ["-C", directory, "status", "--porcelain"],
        { encoding: "utf8" },
      ).trim();
      const repository = execFileSync(
        "git",
        ["-C", directory, "remote", "get-url", "origin"],
        { encoding: "utf8" },
      ).trim();
      console.log(
        await syncBundledPlugin(directory, { repository, commit, dirty }),
      );
    }
    console.log(await prepareBundledPlugins());
  } else throw new Error("Expected verify or sync");
}
