import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { statSync } from "node:fs";
import { prepareWindowsDevRuntime } from "./dev-runtime.mjs";
import { prepareWindowsConsoleNode } from "./distribution/console-node.mjs";
const require = createRequire(import.meta.url);
const [command, ...args] = process.argv.slice(2);
const prepareOnly = args.includes("--prepare-only");
if (prepareOnly && command !== "dev")
  throw new Error("--prepare-only is supported by dev");
const forwarded = [];
for (let i = 0; i < args.length; i++) {
  const variable = {
    "--plugins-dir": "YOMNI_PLUGINS_DIR",
    "--config": "YOMNI_CONFIG",
  }[args[i]];
  if (!variable) {
    if (args[i] !== "--prepare-only") forwarded.push(args[i]);
    continue;
  }
  const value = args[++i];
  if (!value || value.startsWith("--"))
    throw new Error("Missing path argument");
  process.env[variable] = resolve(value);
}
if (
  (process.env.YOMNI_PLUGINS_DIR) &&
  !statSync(
    process.env.YOMNI_PLUGINS_DIR,
  ).isDirectory()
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
if (process.env.YOMNI_PLUGINS_DIR)
  run("tools/plugin-build/build.mjs");
if (process.platform === "win32" && command !== "package")
  await prepareWindowsConsoleNode();
if (command !== "dev")
  run(require.resolve("typescript/bin/tsc"), [
    "--noEmit",
    "-p",
    "tsconfig.core.json",
  ]);
const electronVite = join(
  dirname(require.resolve("electron-vite/package.json")),
  "bin/electron-vite.js",
);
// Application renderers come from plugin packages and have no electron-vite entry.
const electronViteArgs = [
  command === "dev" ? "dev" : "build",
  "--ignoreConfigWarning",
  ...forwarded,
];
if (prepareOnly)
  console.log(
    `[dev:entry] ${JSON.stringify({ command: electronVite, args: electronViteArgs, plugins: process.env.YOMNI_PLUGINS_DIR })}`,
  );
else {
  if (command === "dev" && process.platform === "win32")
    process.env.ELECTRON_EXEC_PATH = await prepareWindowsDevRuntime();
  run(electronVite, electronViteArgs);
}
if (command === "build") run("tools/distribution/prepare-product-plugins.mjs");
if (command === "package") run("tools/distribution/package-desktop.mjs");
