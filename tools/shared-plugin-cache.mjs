import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { pluginBuildFingerprint } from "./plugin-build-cache.mjs";

const digest = (value) => createHash("sha256").update(value).digest("hex");

export function sharedPluginCacheRoot(workspace) {
  try {
    const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: workspace, encoding: "utf8", windowsHide: true,
    }).trim();
    return join(common, "pal-cache", "plugins-v1");
  } catch {
    return join(workspace, "apps/desktop/artifacts/shared-plugin-cache-v1");
  }
}

export function developmentDataDirectory(workspace) {
  return join(workspace, "apps/desktop/artifacts/dev-data");
}

async function inventory(root, prefix = "") {
  const result = {};
  for (const entry of (await readdir(join(root, prefix), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(result, await inventory(root, name));
    else if (entry.isFile()) result[name] = digest(await readFile(join(root, name)));
    else throw new Error(`Cache outputs must be regular files: ${name}`);
  }
  return result;
}

async function validEntry(entry) {
  try {
    const expected = JSON.parse(await readFile(join(entry, "files.json"), "utf8"));
    const actual = await inventory(join(entry, "dist"));
    return Object.keys(actual).length > 0 && JSON.stringify(actual) === JSON.stringify(expected);
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(error.code) || error instanceof SyntaxError) return false;
    throw error;
  }
}

/** Cache entries are immutable. Publish via an atomic directory rename; concurrent
 * misses may build twice, but never observe or overwrite an unfinished entry.
 * Only regular dist files are shared, never node_modules or live runtime state.
 */
export async function cachedDevelopmentBuild({ directory, workspace, build, cacheRoot = sharedPluginCacheRoot(workspace), sharedInputs, runtime }) {
  const inputs = sharedInputs ?? [
    join(workspace, "package-lock.json"),
    join(workspace, "apps/desktop/artifacts/dev-asset-state.json"),
    join(workspace, "apps/desktop/package.json"),
    join(workspace, "tools/shared-plugin-cache.mjs"),
    join(workspace, "tools/plugin-build-cache.mjs"),
  ];
  runtime ??= `${process.platform}/${process.arch}/node-${process.version}-${process.versions.modules}/electron-${createRequire(join(workspace, "apps/desktop/package.json"))("electron/package.json").version}/${process.env.NODE_ENV ?? ""}`;
  const fingerprint = () => pluginBuildFingerprint(directory, inputs);
  const before = await fingerprint();
  const key = digest(`v1\0${runtime}\0${before}`);
  const entry = join(cacheRoot, key);
  // In-place frontend builds can emit outside dist; do not partially cache them.
  const metadata = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
  const manifest = JSON.parse(await readFile(resolve(directory, metadata.pal.manifest), "utf8"));
  const portable = [...Object.values(manifest.frontends ?? {}), ...Object.values(manifest.hostRenderers ?? {})]
    .every(({ root }) => root === "dist" || root.startsWith("dist/"));
  if (portable && await validEntry(entry)) {
    const files = await readFile(join(entry, "files.json"), "utf8");
    const local = await inventory(join(directory, "dist")).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (JSON.stringify(local) === files) return "unchanged";
    // Copy into this worktree: a plugin or subsequent build cannot mutate peers.
    const stage = join(directory, `.pal-cache-${randomUUID()}`);
    try {
      await cp(join(entry, "dist"), stage, { recursive: true });
      if (JSON.stringify(await inventory(stage)) !== files)
        throw new Error("Shared plugin cache changed while restoring");
      await rm(join(directory, "dist"), { recursive: true, force: true });
      await rename(stage, join(directory, "dist"));
    } finally { await rm(stage, { recursive: true, force: true }); }
    return "restored";
  }
  // Do not carry removed workers/assets from a previous branch into a new entry.
  await rm(join(directory, "dist"), { recursive: true, force: true });
  await build();
  if (await fingerprint() !== before) throw new Error(`Plugin inputs changed during build: ${directory}; retry startup`);
  if (!portable) return "built";
  await mkdir(cacheRoot, { recursive: true });
  const stage = join(cacheRoot, `.pending-${randomUUID()}`);
  try {
    await cp(join(directory, "dist"), join(stage, "dist"), { recursive: true });
    const files = await inventory(join(stage, "dist"));
    if (!Object.keys(files).length) throw new Error(`Empty plugin build: ${directory}`);
    await writeFile(join(stage, "files.json"), JSON.stringify(files));
    try { await rename(stage, entry); }
    catch (error) {
      if (!["EEXIST", "ENOTEMPTY", "EPERM"].includes(error.code)) throw error;
      // Another publisher won, or a corrupt entry exists. Never overwrite it.
    }
  } finally { await rm(stage, { recursive: true, force: true }); }
  return "built";
}
