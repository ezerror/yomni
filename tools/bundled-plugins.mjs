import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  access,
  mkdir,
  readFile,
  writeFile,
  rename,
  rm,
} from "node:fs/promises";
import { execFileSync } from "node:child_process";
const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const app = join(workspace, "apps/desktop");
export const packageRoot = join(app, "plugin-packages");
const require = createRequire(join(app, "package.json"));
let api;
export async function packageApi() {
  if (!api) {
    const output = join(app, `artifacts/package-tools/api-${process.pid}.cjs`);
    await mkdir(dirname(output), { recursive: true });
    await require("esbuild").build({
      stdin: {
        contents:
          'export * from "./src/main/plugins/bundled-plugin-packages"; export { inspectPluginPackage } from "./src/main/plugins/packages/inspect-package";',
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
    api = require(output);
  }
  return api;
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
  const run = (args) =>
    execFileSync(process.execPath, args, {
      cwd: workspace,
      stdio: "inherit",
      env: process.env,
      windowsHide: true,
    });
  run([npm, "run", "dev:prepare"]);
  // The sync subprocess verifies only after all missing entries are available.
  run([fileURLToPath(import.meta.url), "sync", ...missing]);
}
/** Tooling verifies the recorded target without claiming to execute it on this Node runtime. */
export async function prepareBundledPlugins(
  ids,
  cache = join(app, "artifacts/bundled-plugins"),
) {
  const { readBundledPluginLock, unpackBundledPlugins } = await packageApi();
  await ensureBundledArchives(await readBundledPluginLock(packageRoot), ids);
  const lock = await readBundledPluginLock(packageRoot),
    host = JSON.parse(await readFile(join(app, "package.json"), "utf8"));
  return unpackBundledPlugins(
    packageRoot,
    cache,
    host.version,
    ids,
    inventoryRuntime(lock, ids),
  );
}
/** Standard npm pack -> target Electron pnpm preparation -> complete offline tree. */
export async function syncBundledPlugin(
  directory,
  source,
  approvedBuilds = [],
) {
  const pkg = JSON.parse(
    await readFile(join(directory, "package.json"), "utf8"),
  );
  const tools = join(workspace, "packages/plugin-build/dist");
  const out = join(app, "release/plugin-npm");
  await mkdir(out, { recursive: true });
  execFileSync(
    process.execPath,
    [join(tools, "package.mjs"), "pack", directory, "--out", out],
    { cwd: app, stdio: "inherit", windowsHide: true },
  );
  const compiler = join(app, "artifacts/package-tools/prepare.cjs");
  await mkdir(dirname(compiler), { recursive: true });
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
  const resultFile = join(
    app,
    `artifacts/package-tools/result-${process.pid}.json`,
  );
  const archive = join(
    out,
    `${pkg.name.replace("@", "").replace("/", "-")}-${pkg.version}.tgz`,
  );
  execFileSync(
    require("electron"),
    [
      compiler,
      archive,
      join(app, "artifacts/plugin-installations"),
      packageRoot,
      resultFile,
      JSON.stringify(approvedBuilds),
    ],
    {
      cwd: app,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      stdio: "inherit",
      windowsHide: true,
    },
  );
  const prepared = JSON.parse(await readFile(resultFile, "utf8"));
  const name = pkg.yomni.id.replace(/^yomni\./, "");
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name))
    throw new Error("Invalid first-party source identity");
  const entry = { ...prepared, directory: name, source };
  const { readBundledPluginLock } = await packageApi(),
    lock = await readBundledPluginLock(packageRoot),
    old = lock.plugins.find((x) => x.id === entry.id);
  const next = {
    format: 2,
    plugins: [...lock.plugins.filter((x) => x.id !== entry.id), entry].sort(
      (a, b) => a.id.localeCompare(b.id),
    ),
  };
  const pending = join(packageRoot, `lock-${process.pid}.pending`);
  await writeFile(pending, JSON.stringify(next, null, 2) + "\n");
  await rename(pending, join(packageRoot, "lock.json"));
  if (old && old.package !== entry.package)
    await rm(join(packageRoot, old.package), { force: true });
  return entry;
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
