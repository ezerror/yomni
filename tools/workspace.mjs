import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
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

function run(directory, ...args) {
  const result = spawnSync(process.execPath, [npmCli, ...args], {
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
    for (const directory of [host, plugins]) run(directory, "ci");
    break;
  case "dev":
  case "build":
  case "package:desktop": {
    if (!existsSync(pluginDir) || !existsSync(config)) {
      throw new Error("The first-party plugin directory or config is missing.");
    }
    run(
      host,
      "run",
      command,
      "--",
      "--plugins-dir",
      pluginDir,
      "--config",
      config,
      ...forwarded,
    );
    break;
  }
  case "build:plugins":
    if (forwarded.length) throw new Error("build:plugins takes no arguments");
    run(plugins, "run", "build");
    break;
  default:
    throw new Error(`Unknown workspace command: ${command ?? ""}`);
}
