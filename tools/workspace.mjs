import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const host = join(root, "modera-app");
const config = join(host, "core/config/default.yml");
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

function ensureUi() {
  run(root, "run", "ui:prepare");
}

function hostArgs(command) {
  return ["run", command, "--", ...forwarded];
}
function firstPartyEnv(overrides = {}) {
  return {
    ...process.env,
    MODERA_DEFAULT_CONFIG: config,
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

async function prepareCorePlugins(parent) {
  run(host, "run", "build:devkit");
  const { prepareBundledPackages } =
    await import("../modera-app/core/tools/distribution/bundled-packages.mjs");
  const pkg = JSON.parse(await readFile(join(host, "package.json"), "utf8"));
  const plugins = await prepareBundledPackages(
    join(host, "core/config/bundled-plugins.lock.json"),
    join(parent, "plugins"),
    {
      packageDirectory: process.env.MODERA_BUNDLED_PACKAGES_DIR,
      hostVersion: pkg.version,
    },
  );
  const { writeBundledComposition } = await import("../modera-app/core/tools/distribution/bundled-composition.mjs");
  const composition = await writeBundledComposition(config, plugins, join(parent, "default.yml"));
  return { plugins, composition };
}

switch (command) {
  case "package:desktop:locked":
    runWithEnv(
      host,
      {
        ...process.env,
        MODERA_BUNDLED_PLUGINS_LOCK:
          process.env.MODERA_BUNDLED_PLUGINS_LOCK ||
          join(host, "core/config/bundled-plugins.lock.json"),
      },
      "run",
      "package:desktop",
      "--",
      ...forwarded,
    );
    break;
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
      for (const directory of [host]) run(directory, "ci");
    }
    break;
  case "dev": {
    if (forwarded.includes("--plugins-dir")) {
      runWithEnv(host, firstPartyEnv(), "run", "dev", "--", ...forwarded);
      break;
    }
    const profiles = join(host, "artifacts", "dev-plugins");
    mkdirSync(profiles, { recursive: true });
    const corePlugins = await prepareCorePlugins(
      mkdtempSync(join(profiles, "core-")),
      true,
    );
    process.stdout.write(`Modera plugins: ${corePlugins.plugins}\n`);
    runWithEnv(
      host,
      firstPartyEnv({ MODERA_TRUSTED_CORE_PLUGINS_DIR: corePlugins.plugins, MODERA_DEFAULT_CONFIG: corePlugins.composition }),
      "run",
      "dev",
      "--",
      "--plugins-dir",
      corePlugins.plugins,
      ...forwarded,
    );
    break;
  }
  case "build":
  case "package:desktop":
    runWithEnv(
      host,
      firstPartyEnv(
        command === "package:desktop"
          ? {
              MODERA_BUNDLED_PLUGINS_LOCK: join(
                host,
                "core/config/bundled-plugins.lock.json",
              ),
            }
          : {},
      ),
      ...hostArgs(command),
    );
    break;
  case "dev:fresh": {
    if (forwarded.includes("--plugins-dir"))
      throw new Error("dev:fresh always uses the shipped plugin selection");
    const profiles = join(host, "artifacts", "test-profiles");
    mkdirSync(profiles, { recursive: true });
    const dataDir = mkdtempSync(join(profiles, "profile-"));
    const freshPlugins = await prepareCorePlugins(dataDir, true);
    process.stdout.write(`Fresh Modera data: ${dataDir}\n`);
    process.stdout.write(`Fresh Modera plugins: ${freshPlugins.plugins}\n`);
    runWithEnv(
      host,
      firstPartyEnv({
        MODERA_DATA_DIR: dataDir,
        MODERA_TRUSTED_CORE_PLUGINS_DIR: freshPlugins.plugins,
        MODERA_DEFAULT_CONFIG: freshPlugins.composition,
      }),
      "run",
      "dev",
      "--",
      "--plugins-dir",
      freshPlugins.plugins,
      ...forwarded,
    );
    break;
  }
  case "build:plugins":
  case "package:plugins":
    {
      const result = spawnSync(
        process.execPath,
        [
          join(root, "tools/independent-plugins.mjs"),
          command === "build:plugins" ? "build" : "pack",
          ...forwarded,
        ],
        { cwd: root, stdio: "inherit", windowsHide: true },
      );
      if (result.error) throw result.error;
      if (result.status !== 0) process.exit(result.status ?? 1);
    }
    break;
  default:
    throw new Error(`Unknown workspace command: ${command ?? ""}`);
}
