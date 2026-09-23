import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const host = join(root, "Modera");
const plugins = join(root, "Modera-Plugins");
const pluginDir = join(plugins, "plugins");
const config = join(host, "core", "config", "first-party.yml");
const [command, ...forwarded] = process.argv.slice(2);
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

function run(directory, ...args) {
  runWithEnv(directory, process.env, ...args);
}

function hostArgs(command) {
  if (!existsSync(pluginDir) || !existsSync(config)) {
    throw new Error("The first-party plugin directory or config is missing.");
  }
  return [
    "run",
    command,
    "--",
    "--plugins-dir",
    pluginDir,
    ...forwarded,
  ];
}

function firstPartyEnv(overrides = {}) {
  return {
    ...process.env,
    MODERA_DEFAULT_CONFIG: config,
    MODERA_TRUSTED_CORE_AGENT_DIR: join(pluginDir, "default-agent"),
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
      run(host, "ci", "--ignore-scripts");
      run(host, "rebuild", "electron", "esbuild", "node-pty");
      run(plugins, "ci", "--ignore-scripts");
      run(plugins, "rebuild", "esbuild", "node-pty");
      verifyNativeDependencies(host, true);
      verifyNativeDependencies(plugins, false);
      run(host, "run", "build:devkit");
    } else {
      for (const directory of [host, plugins]) run(directory, "ci");
    }
    break;
  case "dev":
  case "build":
  case "package:desktop":
    runWithEnv(host, firstPartyEnv(), ...hostArgs(command));
    break;
  case "dev:fresh": {
    const args = hostArgs("dev");
    const profiles = join(host, "artifacts", "test-profiles");
    mkdirSync(profiles, { recursive: true });
    const dataDir = mkdtempSync(join(profiles, "profile-"));
    process.stdout.write(`Fresh Modera data: ${dataDir}\n`);
    runWithEnv(
      host,
      firstPartyEnv({ MODERA_DATA_DIR: dataDir }),
      ...args,
    );
    break;
  }
  case "build:plugins":
    if (forwarded.length) throw new Error("build:plugins takes no arguments");
    run(plugins, "run", "build");
    break;
  case "package:plugins":
    run(plugins, "run", "build");
    run(plugins, "run", "package", "--", ...forwarded);
    break;
  default:
    throw new Error(`Unknown workspace command: ${command ?? ""}`);
}
