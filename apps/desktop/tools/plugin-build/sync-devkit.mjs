import { execFileSync } from "node:child_process";
import { resolve, dirname, join } from "node:path";

const [target, ...options] = process.argv.slice(2);
if (!target || options.length)
  throw new Error("Usage: npm run sync:devkit -- <external-plugin-directory>");
const destination = resolve(process.env.INIT_CWD ?? process.cwd(), target);
const npm =
  process.env.npm_execpath ??
  join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");

execFileSync(
  process.execPath,
  [
    npm,
    "install",
    "--save-dev",
    "@anypal/contracts@latest",
    "@anypal/plugin-sdk@latest",
    "@anypal/plugin-build@latest",
    "@anypal/ui@latest",
    "--no-audit",
    "--no-fund",
  ],
  { cwd: destination, stdio: "inherit", windowsHide: true },
);
console.log("PAL devkit dependencies updated from npm.");
