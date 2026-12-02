import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { execFileSync, spawn } from "node:child_process";
import lockfile from "proper-lockfile";
const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const app = join(workspace, "apps/desktop");
export const packageRoot = join(app, "plugin-packages");
const require = createRequire(join(app, "package.json"));
let api;
export function packageApi() {
  return (api ??= (async () => {
    const output = join(app, `artifacts/package-tools/api-${process.pid}.cjs`);
    await mkdir(dirname(output), { recursive: true });
    await require("esbuild").build({
      stdin: {
        contents:
          'export * from "./src/main/plugins/bundled-plugin-packages"; export { inspectPluginPackage, inspectPluginPackageFiles } from "./src/main/plugins/packages/inspect-package"; export { parseBundledPluginLayout } from "./src/main/plugins/product-plugin-root"; export { writeAtomicText } from "./src/main/infrastructure/atomic-file";',
        resolveDir: app,
        loader: "ts",
      },
      outfile: output,
      bundle: true,
      platform: "node",
      format: "cjs",
      packages: "external",
      tsconfig: join(app, "tsconfig.json"),
      logLevel: "silent",
    });
    return require(output);
  })().catch((error) => {
    api = undefined;
    throw error;
  }));
}
export async function bundledSkillCatalog(directory = join(app, "skills")) {
  const value = JSON.parse(
    await readFile(join(directory, "catalog.json"), "utf8"),
  );
  if (
    !Array.isArray(value.skills) ||
    value.skills.some(
      (skill) =>
        !skill ||
        typeof skill.id !== "string" ||
        !skill.id ||
        typeof skill.path !== "string" ||
        !skill.path ||
        isAbsolute(skill.path) ||
        skill.path.split(/[\\/]/).includes(".."),
    )
  )
    throw new Error(
      "Bundled skill metadata must use identities and relative resource paths",
    );
  if (
    new Set(value.skills.map((skill) => skill.id)).size !== value.skills.length
  )
    throw new Error("Duplicate bundled skill identity");
  return value.skills;
}
export function inventoryRuntime(lock, ids) {
  const selected = ids
    ? lock.plugins.filter((x) => ids.includes(x.id))
    : lock.plugins;
  if (!selected.length) throw new Error("Empty plugin inventory");
  const { platform, arch, modules } = selected[0];
  if (
    selected.some(
      (x) =>
        x.platform !== platform || x.arch !== arch || x.modules !== modules,
    )
  )
    throw new Error("Mixed target runtime inventory");
  return { platform, arch, modules };
}

async function withDirectoryLock(directory, operation) {
  const release = await lockfile.lock(directory, {
    stale: 30_000,
    retries: { retries: 1_200, factor: 1, minTimeout: 250 },
  });
  try {
    return await operation();
  } finally {
    await release();
  }
}

/** Use one validated inventory throughout verification, including the cache bindings. */
export async function unpackBundledSnapshot(
  root,
  cache,
  hostVersion,
  lock,
  ids,
) {
  const { unpackBundledPlugins } = await packageApi();
  await mkdir(cache, { recursive: true });
  // Separate tool processes can otherwise initialize the same installation and junctions.
  return withDirectoryLock(cache, () =>
    unpackBundledPlugins(
      root,
      cache,
      hostVersion,
      ids,
      inventoryRuntime(lock, ids),
      lock,
    ),
  );
}

/** Source checkouts generate offline packages locally; Git stores only their lock. */
export async function ensureBundledArchives(lock, ids) {
  const selected = lock.plugins.filter((item) => !ids || ids.includes(item.id));
  const missing = [];
  for (const item of selected) {
    try {
      await access(join(packageRoot, item.package));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      missing.push(item.directory);
    }
  }
  if (!missing.length) return;
  console.log(`Building missing bundled packages: ${missing.join(", ")}`);
  const npm = process.env.npm_execpath;
  if (!npm)
    throw new Error("Run npm run build:plugins to generate bundled packages.");
  await runPreparation(process.execPath, [npm, "run", "dev:prepare"], {
    cwd: workspace,
  });
  // The sync subprocess verifies only after all missing entries are available.
  await runPreparation(
    process.execPath,
    [fileURLToPath(import.meta.url), "sync", ...missing],
    { cwd: workspace },
  );
}
/** Tooling verifies the recorded target without claiming to execute it on this Node runtime. */
export async function prepareBundledPlugins(
  ids,
  cache = join(app, "artifacts/bundled-plugins"),
) {
  const { readBundledPluginLock } = await packageApi();
  await ensureBundledArchives(await readBundledPluginLock(packageRoot), ids);
  const lock = await readBundledPluginLock(packageRoot),
    host = JSON.parse(await readFile(join(app, "package.json"), "utf8"));
  return unpackBundledSnapshot(packageRoot, cache, host.version, lock, ids);
}

function runPreparation(file, args, { cwd = app, env = process.env } = {}) {
  return new Promise((done, fail) => {
    const child = spawn(file, args, {
      cwd,
      env,
      stdio: "inherit",
      windowsHide: true,
    });
    child.once("error", fail);
    child.once("close", (code, signal) => {
      if (code === 0) done();
      else
        fail(new Error("Plugin preparation exited with " + (signal ?? code)));
    });
  });
}

async function archiveDigest(path) {
  const info = await lstat(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!info) return undefined;
  if (!info.isFile() || info.isSymbolicLink())
    throw new Error("Invalid bundled archive: " + path);
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

async function publishBundledArchive(root, archive, entry) {
  const { readBundledPluginLock, parseBundledPluginLock, writeAtomicText } =
    await packageApi();
  const current = await readBundledPluginLock(root);
  const unchanged = current.plugins.filter((item) => item.id !== entry.id);
  const makeLock = (record) =>
    parseBundledPluginLock({
      format: current.format,
      plugins: [...unchanged, record].sort((a, b) => a.id.localeCompare(b.id)),
    });
  let next = makeLock(entry);
  let target = join(root, entry.package);
  let digest = await archiveDigest(target);
  if (digest !== undefined && digest !== entry.sha256) {
    // Receipts name the installation generation. Distinct archive bytes need distinct paths.
    entry = {
      ...entry,
      package: entry.package.replace(
        /\.yomni\.tgz$/,
        "-" + entry.sha256.slice(0, 12) + ".yomni.tgz",
      ),
    };
    next = makeLock(entry);
    target = join(root, entry.package);
    digest = await archiveDigest(target);
  }
  if (digest === undefined) await rename(archive, target);
  else if (digest !== entry.sha256)
    throw new Error("Bundled archive name collision: " + entry.package);
  // Readers can keep using any earlier lock snapshot. Archives are immutable.
  await writeAtomicText(
    join(root, "lock.json"),
    JSON.stringify(next, null, 2) + "\n",
  );
  return entry;
}

/** Standard npm pack -> target Electron pnpm preparation -> complete offline tree. */
export async function syncBundledPlugin(
  directory,
  source,
  approvedBuilds = [],
  root = packageRoot,
) {
  const pkg = JSON.parse(
    await readFile(join(directory, "package.json"), "utf8"),
  );
  const name = pkg.yomni.id.replace(/^yomni\./, "");
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name))
    throw new Error("Invalid first-party source identity");
  const buildRoot = resolve(dirname(root), "artifacts/package-tools");
  const npmOutput = resolve(dirname(root), "release/plugin-npm");
  await mkdir(buildRoot, { recursive: true });
  // Pack can rebuild the same source tree and emits standard, versioned npm filenames.
  // Keep those writes and the final read/merge/write of the inventory in one lock.
  return withDirectoryLock(root, async () => {
    const scratch = await mkdtemp(join(buildRoot, "sync-"));
    try {
      await mkdir(npmOutput, { recursive: true });
      await runPreparation(process.execPath, [
        join(workspace, "packages/plugin-build/dist/package.mjs"),
        "pack",
        directory,
        "--out",
        npmOutput,
      ]);
      const compiler = join(scratch, "prepare.cjs");
      await require("esbuild").build({
        entryPoints: [join(app, "tools/plugin-build/prepare-offline.ts")],
        outfile: compiler,
        bundle: true,
        platform: "node",
        format: "cjs",
        packages: "external",
        tsconfig: join(app, "tsconfig.json"),
        logLevel: "error",
      });
      const resultFile = join(scratch, "result.json");
      const npmArchive = join(
        npmOutput,
        `${pkg.name.replace("@", "").replace("/", "-")}-${pkg.version}.tgz`,
      );
      await runPreparation(
        require("electron"),
        [
          compiler,
          npmArchive,
          resolve(dirname(root), "artifacts/plugin-installations"),
          scratch,
          resultFile,
          JSON.stringify(approvedBuilds),
        ],
        { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } },
      );
      const prepared = JSON.parse(await readFile(resultFile, "utf8"));
      const entry = { ...prepared, directory: name, source };
      return await publishBundledArchive(
        root,
        join(scratch, entry.package),
        entry,
      );
    } finally {
      const inside = relative(buildRoot, await realpath(scratch));
      if (!inside.startsWith("sync-") || dirname(inside) !== ".")
        throw new Error("Unsafe bundled sync cleanup");
      await rm(scratch, { recursive: true, force: true });
    }
  });
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [command, ...arguments_] = process.argv.slice(2);
  const names = [],
    approvedBuilds = [];
  for (let index = 0; index < arguments_.length; index++) {
    const value = arguments_[index];
    if (value !== "--approve-build") {
      names.push(value);
      continue;
    }
    const approved = arguments_[++index];
    if (
      !approved ||
      !/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+@\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i.test(
        approved,
      )
    )
      throw new Error("--approve-build requires an exact package@version");
    approvedBuilds.push(approved);
  }
  if (approvedBuilds.length && (command !== "sync" || names.length !== 1))
    throw new Error(
      "Dependency build approval applies to exactly one sync target",
    );
  if (command === "verify") console.log(await prepareBundledPlugins());
  else if (command === "sync") {
    if (!names.length)
      throw new Error("Usage: npm run sync:plugins -- <name> [...names]");
    const { resolvePlugin } = await import("./plugin-dev.mjs");
    for (const name of names) {
      const directory = resolvePlugin(name, workspace),
        git = (args) =>
          execFileSync("git", ["-C", directory, ...args], {
            encoding: "utf8",
          }).trim();
      const repository = git(["remote", "get-url", "origin"]);
      const sourceRoot = git(["rev-parse", "--show-toplevel"]);
      if (
        resolve(sourceRoot) !== workspace ||
        !/^(https:\/\/github\.com\/|git@github\.com:)ezerror\/(?:yomni|yomni)(?:\.git)?$/.test(
          repository,
        )
      )
        throw new Error(
          "Bundled plugin sources must belong to the ezerror/yomni monorepo",
        );
      const source = {
        repository: "https://github.com/ezerror/yomni.git",
        directory: relative(workspace, directory).replaceAll("\\", "/"),
        commit: git(["rev-parse", "HEAD"]),
        // Generated lock/archive changes do not alter the plugin's source inputs.
        dirty: !!git([
          "status",
          "--porcelain",
          "--",
          ...[
            relative(workspace, directory).replaceAll("\\", "/"),
            "packages",
            "tools",
            "apps/desktop/src",
            "apps/desktop/tools",
            "apps/desktop/config",
            "package.json",
            "package-lock.json",
          ].map((path) => `:(top)${path}`),
        ]),
      };
      console.log(await syncBundledPlugin(directory, source, approvedBuilds));
    }
    console.log(await prepareBundledPlugins());
  } else throw new Error("Expected verify or sync");
}
