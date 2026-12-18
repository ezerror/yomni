import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseDevUserDirectory,
  prepareDevUserDirectory,
} from "./dev-user-directory.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const host = join(root, "apps/desktop");
let pluginDir;
const config = join(host, "config", "default.yml");
const [command, ...rawArgs] = process.argv.slice(2);
// Never propagate a comparison session to ordinary nested developer commands.
delete process.env.YOMNI_DEV_PRODUCTION_DATA;
let forwarded = rawArgs;
const pluginOption = forwarded.findIndex(
  (arg) => arg === "--plugin" || arg.startsWith("--plugin="),
);
const requestedPlugin =
  pluginOption >= 0
    ? (forwarded[pluginOption].split("=")[1] ?? forwarded[pluginOption + 1])
    : process.env.npm_config_plugin === "true"
      ? forwarded[0]
      : process.env.npm_config_plugin;
if (command === "dev" && requestedPlugin) {
  const { startPluginDev } = await import("./plugin-dev.mjs");
  const remaining = [...forwarded];
  if (pluginOption >= 0)
    remaining.splice(
      pluginOption,
      forwarded[pluginOption].includes("=") ? 1 : 2,
    );
  else if (process.env.npm_config_plugin === "true") remaining.shift();
  const dryRun = remaining.includes("--dry-run");
  const result = await startPluginDev(requestedPlugin, root, {
    args: remaining.filter((arg) => arg !== "--dry-run"),
    dryRun,
  });
  if (dryRun) console.log(JSON.stringify(result, null, 2));
  process.exit(0);
}
if (
  (pluginOption >= 0 || process.env.npm_config_plugin === "true") &&
  !requestedPlugin
)
  throw new Error("--plugin requires a plugin name or path");
const userDirectory = parseDevUserDirectory(forwarded);
if (userDirectory.userDir !== undefined && command !== "dev")
  throw new Error(
    "--user-dir is supported by dev; use dev -- --user-dir new for a fresh profile",
  );
forwarded = userDirectory.args;
const npmCli = process.env.npm_execpath;

if (!npmCli || !existsSync(npmCli)) {
  throw new Error("Run this command through npm run from the workspace root.");
}

function runWithEnv(directory, env, ...args) {
  const result = spawnSync(process.execPath, [npmCli, ...args], {
    cwd: directory,
    stdio: "inherit",
    windowsHide: true,
    env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function runDevWithEnv(directory, env, ...args) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [npmCli, ...args], {
      cwd: directory,
      env,
      stdio: "inherit",
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      if (process.platform === "win32") {
        spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
          windowsHide: true,
          stdio: "ignore",
        });
      } else {
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch {
          child.kill("SIGTERM");
        }
      }
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    const cleanup = () => {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
    };
    child.once("error", (error) => {
      cleanup();
      fail(error);
    });
    child.once("exit", (code) => {
      cleanup();
      if (stopping) process.exit(130);
      else if (code === 0) done();
      else fail(new Error(`npm ${args.join(" ")} exited ${code}`));
    });
  });
}

function run(directory, ...args) {
  runWithEnv(directory, process.env, ...args);
}

function ensureUi() {
  run(root, "run", "ui:prepare");
}

function hostArgs(command) {
  if (!existsSync(pluginDir) || !existsSync(config)) {
    throw new Error("The first-party plugin directory or config is missing.");
  }
  return ["run", command, "--", "--plugins-dir", pluginDir, ...forwarded];
}

function firstPartyEnv(overrides = {}) {
  return {
    ...process.env,
    YOMNI_DEFAULT_CONFIG: config,
    YOMNI_TRUSTED_CORE_PLUGINS_DIR: pluginDir,
    ...overrides,
  };
}

function verifyNativeDependencies(directory, includeElectron) {
  const code = `
    const fs = require("node:fs");
    const Database = require("better-sqlite3");
    const db = new Database(":memory:");
    try {
      if (db.prepare("select 1 as value").get().value !== 1)
        throw new Error("better-sqlite3 query failed");
    } finally {
      db.close();
    }
    if (typeof require("node-pty").spawn !== "function")
      throw new Error("node-pty is unavailable");
    ${includeElectron ? 'if (!fs.existsSync(require("electron"))) throw new Error("Electron binary is unavailable");' : ""}
  `;
  const result = spawnSync(process.execPath, ["-e", code], {
    cwd: directory,
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

switch (command) {
  case "setup":
    if (forwarded.length) throw new Error("setup takes no arguments");
    if (process.platform === "win32") {
      // better-sqlite3 v13 bundles a Windows binary, but npm still invokes
      // node-gyp implicitly during npm ci. Install it without scripts, then
      // run the actual setup scripts needed by the other native packages.
      run(root, "ci", "--ignore-scripts");
      run(root, "rebuild", "electron", "esbuild", "node-pty");
      run(root, "run", "postinstall", "--if-present");
      verifyNativeDependencies(host, true);
    } else {
      run(root, "ci");
    }
    ensureUi();
    run(host, "run", "build:devkit");
    break;
  case "dev":
  case "dev:production-data":
  case "dev:fresh": {
    const shared = command === "dev:production-data";
    if (shared && requestedPlugin)
      throw new Error("Use npm run dev -- --plugin for plugin development");
    const fresh = command === "dev:fresh";
    const provided = forwarded.includes("--plugins-dir");
    const dryRun = forwarded.includes("--dry-run");
    const prepareOnly = forwarded.includes("--prepare-only");
    forwarded = forwarded.filter((arg) => arg !== "--dry-run");
    if (fresh && provided)
      throw new Error("dev:fresh always uses the shipped plugin selection");
    if (dryRun) {
      console.log(
        JSON.stringify(
          {
            mode: provided ? "directory" : "bundled",
            host,
            config,
            ...(shared
              ? { userDir: "installed profile", electron: "runtime/electron-dev" }
              : fresh
                ? { userDir: "new" }
                : userDirectory.userDir === undefined
                  ? {}
                  : { userDir: userDirectory.userDir }),
            args: forwarded,
          },
          null,
          2,
        ),
      );
      break;
    }
    if (shared) {
      if (process.env.YOMNI_TEST_DATA)
        throw new Error("Cannot use installed data in a test session");
      delete process.env.YOMNI_DATA_DIR;
      process.env.YOMNI_DEV_PRODUCTION_DATA = "1";
      console.warn(
        "Yomni Dev shares installed data. Concurrent edits can corrupt conversations. Changes are not synced live.",
      );
    } else if (!prepareOnly) {
      process.env.YOMNI_DATA_DIR = prepareDevUserDirectory(
        fresh ? "new" : userDirectory.userDir,
        {
          fallback: process.env.YOMNI_DATA_DIR || undefined,
          freshRoot: join(host, "artifacts", "test-profiles"),
        },
      );
      console.log(`Yomni data: ${process.env.YOMNI_DATA_DIR}`);
    }
    const started = performance.now();
    const { ensureDevAssets } = await import("./ensure-dev-assets.mjs");
    await ensureDevAssets();
    console.log(`[dev:assets] ${Math.round(performance.now() - started)}ms`);
    if (!provided) {
      const preparing = performance.now();
      pluginDir = await (
        await import("./bundled-plugins.mjs")
      ).prepareBundledPlugins();
      console.log(
        `[dev:packages] locked artifacts ${Math.round(performance.now() - preparing)}ms`,
      );
    }
    console.log(
      `[dev:ready] ${Math.round(performance.now() - started)}ms before desktop launch`,
    );
    await runDevWithEnv(
      host,
      provided
        ? { ...process.env, YOMNI_DEFAULT_CONFIG: config }
        : firstPartyEnv(),
      "--ignore-scripts",
      ...(provided ? ["run", "dev", "--", ...forwarded] : hostArgs("dev")),
    );
    break;
  }
  case "build":
  case "package:desktop":
    pluginDir = await (
      await import("./bundled-plugins.mjs")
    ).prepareBundledPlugins();
    runWithEnv(host, firstPartyEnv(), ...hostArgs(command));
    break;
  case "build:plugins":
    if (forwarded.length) throw new Error("build:plugins takes no arguments");
    console.log(
      "Verified bundled packages:",
      await (await import("./bundled-plugins.mjs")).prepareBundledPlugins(),
    );
    break;
  case "package:plugins":
    throw new Error(
      "Use npm run pack --workspace @yomni/plugin-<name> to package a plugin; npm run sync:plugins -- <name> updates its bundled package.",
    );
  default:
    throw new Error(`Unknown workspace command: ${command ?? ""}`);
}
