import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ui = resolve(dirname(fileURLToPath(import.meta.url)), "../modera-ui");
const npmCli = process.env.npm_execpath;
if (!npmCli || !existsSync(npmCli))
  throw new Error("Run this command through npm run so the npm CLI is available.");

function run(...args) {
  const result = spawnSync(process.execPath, [npmCli, ...args], {
    cwd: ui,
    stdio: "inherit",
    windowsHide: true,
    env: process.env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (!existsSync(join(ui, "node_modules", "typescript"))) run("ci");
run("run", "build");
