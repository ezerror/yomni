import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { statSync } from "node:fs";
const [command, ...args] = process.argv.slice(2);
const forwarded = [];
for (let i = 0; i < args.length; i++) {
  const variable = {
    "--plugins-dir": "MODERA_PLUGINS_DIR",
    "--config": "MODERA_CONFIG",
  }[args[i]];
  if (!variable) {
    forwarded.push(args[i]);
    continue;
  }
  const value = args[++i];
  if (!value || value.startsWith("--"))
    throw new Error("Missing path argument");
  process.env[variable] = resolve(value);
}
if (
  process.env.MODERA_PLUGINS_DIR &&
  !statSync(process.env.MODERA_PLUGINS_DIR).isDirectory()
)
  throw new Error("Plugin root must be a directory");
function run(script, args = []) {
  const result = spawnSync(process.execPath, [resolve(script), ...args], {
    stdio: "inherit",
    env: process.env,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
if (process.env.MODERA_PLUGINS_DIR) run("core/tools/plugin-build/build.mjs");
if (command !== "dev")
  run("node_modules/typescript/bin/tsc", [
    "--noEmit",
    "-p",
    "tsconfig.core.json",
  ]);
run("node_modules/electron-vite/bin/electron-vite.js", [
  command === "dev" ? "dev" : "build",
  ...forwarded,
]);
if (command === "build")
  run("core/tools/distribution/prepare-product-plugins.mjs");
if (command === "package") run("core/tools/distribution/package-desktop.mjs");
