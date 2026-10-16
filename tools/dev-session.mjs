import { pluginSourceDirectory } from "../modera-app/core/packages/plugin-build/src/plugin-source-directory.mjs";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { watch, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const host = join(root, "modera-app");
const args = process.argv.slice(2),
  selected = [];
const forwarded = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--plugin") {
    if (!args[i + 1]) throw new Error("--plugin requires a name or directory");
    selected.push(args[++i]);
  } else if (args[i] !== "--fresh") forwarded.push(args[i]);
}
const children = new Set();
function run(cwd, argv, env = process.env, ipc = false) {
  const child = spawn(process.execPath, argv, {
    cwd,
    env,
    stdio: ipc ? ["inherit", "inherit", "inherit", "ipc"] : "inherit",
    windowsHide: true,
  });
  children.add(child);
  child.once("exit", () => children.delete(child));
  return child;
}
function done(child) {
  return new Promise((ok, fail) => {
    child.once("error", fail);
    child.once("exit", (code) =>
      code === 0 ? ok() : fail(new Error(`Development command exited ${code}`)),
    );
  });
}
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Use npm run dev");
await done(run(root, [npm, "run", "ui:prepare"]));
await done(run(host, [npm, "run", "build:devkit"]));
const artifacts = join(host, "artifacts");
await mkdir(artifacts, { recursive: true });
const profile = args.includes("--fresh")
  ? await mkdtemp(join(artifacts, "dev-profile-"))
  : join(artifacts, "dev-profile");
await mkdir(profile, { recursive: true });
const { prepareBundledPackages } =
  await import("../modera-app/core/tools/distribution/bundled-packages.mjs");
const pkg = JSON.parse(await readFile(join(host, "package.json"), "utf8"));
const gh =
  process.env.MODERA_GH_COMMAND ||
  (existsSync(resolve(root, "../tools/gh.exe"))
    ? resolve(root, "../tools/gh.exe")
    : "gh");
const core = await prepareBundledPackages(
  join(host, "core/config/bundled-plugins.lock.json"),
  join(profile, "core-plugins"),
  {
    gh,
    cacheDirectory: join(artifacts, "bundled-package-cache"),
    packageDirectory: process.env.MODERA_BUNDLED_PACKAGES_DIR,
    hostVersion: pkg.version,
  },
);
const env = {
  ...process.env,
  MODERA_DATA_DIR: profile,
  MODERA_DEV_SESSION_ID: randomUUID(),
  MODERA_DEV_BRIDGE_DIR: join(artifacts, "dev-bridge"),
  MODERA_DEFAULT_CONFIG: join(host, "core/config/default.yml"),
  MODERA_TRUSTED_CORE_PLUGINS_DIR: core,
};
env.MODERA_GH_COMMAND = gh;
console.log(`Modera 开发数据：${profile}`);
const desktop = run(
  host,
  [npm, "run", "dev", "--", "--plugins-dir", core, ...forwarded],
  env,
);
for (const name of selected) {
  const directory = existsSync(resolve(name, "plugin.json"))
    ? resolve(name)
    : pluginSourceDirectory(
        process.env.MODERA_PLUGIN_REPOSITORIES_DIR ||
          resolve(root, "../plugins"),
        name,
      );
  // Separate processes own their SDK junctions and can survive host restarts.
  run(
    directory,
    [
      join(host, "core/packages/plugin-build/dist/dev-live.mjs"),
      directory,
      "--host",
      root,
    ],
    env,
    true,
  );
}
let building = false,
  pending = false,
  debounce;
async function buildSdk() {
  if (building) {
    pending = true;
    return;
  }
  building = true;
  try {
    await done(run(host, [npm, "run", "build:devkit"]));
  } catch (error) {
    console.error(error.message);
  } finally {
    building = false;
    if (pending) {
      pending = false;
      void buildSdk();
    }
  }
}
const watchers = ["contracts", "plugin-sdk", "plugin-build"].map((name) =>
  watch(join(host, "core/packages", name, "src"), { recursive: true }, () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => void buildSdk(), 300);
  }),
);
let stopping = false;
function close() {
  if (stopping) return;
  stopping = true;
  clearTimeout(debounce);
  watchers.forEach((w) => w.close());
  for (const child of children) {
    if (child.connected) child.send({ type: "modera-dev-stop" });
    else child.kill("SIGTERM");
  }
}
process.once("SIGINT", close);
process.once("SIGTERM", close);
desktop.once("exit", close);
