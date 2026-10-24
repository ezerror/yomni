import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Delivered dependency graphs are prepared for Electron's Node ABI. Test them
// with that runtime instead of relaxing the production runtime check.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const temporary = resolve(root, "artifacts/test-temp");
mkdirSync(temporary, { recursive: true });
const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const watch = args.includes("--watch");
const child = spawn(
  require("electron"),
  [require.resolve("vitest/vitest.mjs"), ...(watch ? [] : ["run"]), ...args],
  {
    cwd: root,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      TEMP: temporary,
      TMP: temporary,
      TMPDIR: temporary,
      npm_execpath:
        process.env.npm_execpath ??
        resolve(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js"),
    },
    stdio: "inherit",
    windowsHide: true,
  },
);
child.once("error", (error) => {
  console.error(error);
  process.exitCode = 1;
});
child.once("close", (code) => {
  process.exitCode = code ?? 1;
});
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => child.kill(signal));
