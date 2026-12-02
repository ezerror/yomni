import { pluginSourceDirectory } from "../packages/plugin-build/src/plugin-source-directory.mjs";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp } from "node:fs/promises";
import { watch, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { developmentProfileLocation } from "../apps/desktop/src/main/infrastructure/development-profile.mjs";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const host = join(root, "apps/desktop");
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
    detached: process.platform !== "win32",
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
const fresh = args.includes("--fresh");
const profileDirectory = developmentProfileLocation(
  homedir(),
  fresh ? artifacts : join(artifacts, "dev-profile"),
);
await mkdir(profileDirectory, { recursive: true });
const profile = fresh
  ? await mkdtemp(join(profileDirectory, "dev-profile-"))
  : profileDirectory;
const { prepareBundledPlugins } = await import("./bundled-plugins.mjs");
const core = await prepareBundledPlugins(
  undefined,
  join(profile, "core-plugins"),
);
const env = {
  ...process.env,
  YOMNI_DATA_DIR: profile,
  YOMNI_DEV_SESSION_ID: randomUUID(),
  YOMNI_DEV_BRIDGE_DIR: join(artifacts, "dev-bridge"),
  YOMNI_DEFAULT_CONFIG: join(host, "config/default.yml"),
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: core,
};
console.log(`Yomni 开发数据：${profile}`);
const desktop = run(
  host,
  [npm, "run", "dev", "--", "--plugins-dir", core, ...forwarded],
  env,
);
for (const name of selected) {
  const directory = existsSync(resolve(name, "package.json"))
    ? resolve(name)
    : pluginSourceDirectory(
        (process.env.YOMNI_PLUGIN_SOURCES_DIR ??
          process.env.YOMNI_PLUGIN_SOURCES_DIR) ||
          join(root, "plugins"),
        name,
      );
  // Separate processes own their SDK junctions and can survive host restarts.
  run(
    directory,
    [
      join(root, "packages/plugin-build/dist/dev-live.mjs"),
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
  watch(join(root, "packages", name, "src"), { recursive: true }, () => {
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
    if (child.connected) {
      child.send({ type: "yomni-dev-stop" });
      continue;
    }
    if (!child.pid) continue;
    if (process.platform === "win32") {
      const terminate = spawn(
        "taskkill",
        ["/pid", String(child.pid), "/t", "/f"],
        {
          stdio: "ignore",
          windowsHide: true,
        },
      );
      terminate.once("error", () => child.kill("SIGTERM"));
    } else {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    }
  }
}
process.once("SIGINT", close);
process.once("SIGTERM", close);
desktop.once("exit", close);
