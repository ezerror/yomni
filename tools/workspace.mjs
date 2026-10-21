import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { developmentPluginDirectories } from "./development-plugin-selection.mjs";
import {
  parseDevUserDirectory,
  prepareDevUserDirectory,
} from "./dev-user-directory.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const host = join(root, "modera-app");
let pluginDir;
const config = join(host, "core", "config", "default.yml");
const [command, ...rawArgs] = process.argv.slice(2);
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
if (userDirectory.userDir !== undefined) {
  process.env.MODERA_DATA_DIR = prepareDevUserDirectory(userDirectory.userDir, {
    freshRoot: join(host, "artifacts", "test-profiles"),
  });
  process.stdout.write(`Modera data: ${process.env.MODERA_DATA_DIR}\n`);
}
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
    MODERA_DEFAULT_CONFIG: config,
    MODERA_TRUSTED_CORE_PLUGINS_DIR: pluginDir,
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

async function prepareCorePlugins(parent, includeExamples = false) {
  const { corePluginDirectories } = await import(
    new URL(
      "../modera-app/core/tools/distribution/core-selection.mjs",
      import.meta.url,
    )
  );
  const { prepareBundledPlugins } = await import("./bundled-plugins.mjs");
  pluginDir ??= await prepareBundledPlugins();
  const core = await corePluginDirectories(config, pluginDir, [
    "pal.find-skills",
  ]);
  const selected = includeExamples
    ? developmentPluginDirectories(core, pluginDir)
    : core;
  const destination = join(parent, "plugins");
  mkdirSync(destination, { recursive: true });
  for (const name of selected) {
    // Keep the package attached to its verified pnpm installation and dependencies.
    symlinkSync(
      realpathSync(join(pluginDir, name)),
      join(destination, name),
      process.platform === "win32" ? "junction" : "dir",
    );
  }
  return destination;
}

switch (command) {
  case "setup":
    if (forwarded.length) throw new Error("setup takes no arguments");
    ensureUi();
    if (process.platform === "win32") {
      // better-sqlite3 v13 bundles a Windows binary, but npm still invokes
      // node-gyp implicitly during npm ci. Install it without scripts, then
      // run the actual setup scripts needed by the other native packages.
      run(host, "ci", "--ignore-scripts");
      run(host, "rebuild", "electron", "esbuild", "node-pty");
      verifyNativeDependencies(host, true);
      run(host, "run", "build:devkit");
    } else {
      run(host, "ci");
    }
    break;
  case "dev": {
    if (forwarded.includes("--plugins-dir")) {
      await runDevWithEnv(
        host,
        { ...process.env, MODERA_DEFAULT_CONFIG: config },
        "run",
        "dev",
        "--",
        ...forwarded,
      );
      break;
    }
    const profiles = join(host, "artifacts", "dev-plugins");
    mkdirSync(profiles, { recursive: true });
    const corePlugins = await prepareCorePlugins(
      mkdtempSync(join(profiles, "core-")),
      true,
    );
    process.stdout.write(`Modera plugins: ${corePlugins}\n`);
    await runDevWithEnv(
      host,
      firstPartyEnv({ MODERA_TRUSTED_CORE_PLUGINS_DIR: corePlugins }),
      "run",
      "dev",
      "--",
      "--plugins-dir",
      corePlugins,
      ...forwarded,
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
  case "dev:fresh": {
    if (forwarded.includes("--plugins-dir"))
      throw new Error("dev:fresh always uses the shipped plugin selection");
    const profiles = join(host, "artifacts", "test-profiles");
    mkdirSync(profiles, { recursive: true });
    const dataDir = mkdtempSync(join(profiles, "profile-"));
    const freshPlugins = await prepareCorePlugins(dataDir, true);
    process.stdout.write(`Fresh Modera data: ${dataDir}\n`);
    process.stdout.write(`Fresh Modera plugins: ${freshPlugins}\n`);
    await runDevWithEnv(
      host,
      firstPartyEnv({
        MODERA_DATA_DIR: dataDir,
        MODERA_TRUSTED_CORE_PLUGINS_DIR: freshPlugins,
      }),
      "run",
      "dev",
      "--",
      "--plugins-dir",
      freshPlugins,
      ...forwarded,
    );
    break;
  }
  case "build:plugins":
    if (forwarded.length) throw new Error("build:plugins takes no arguments");
    console.log(
      "Verified bundled packages:",
      await (await import("./bundled-plugins.mjs")).prepareBundledPlugins(),
    );
    break;
  case "package:plugins":
    throw new Error(
      "Plugins are packaged in their independent repositories. Use npm run sync:plugins -- <name> to update a bundled package.",
    );
  default:
    throw new Error(`Unknown workspace command: ${command ?? ""}`);
}
