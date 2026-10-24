import { cp, mkdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [target, ...options] = process.argv.slice(2);
if (!target || options.length)
  throw new Error("Usage: npm run sync:devkit -- <external-plugin-directory>");
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const workspace = resolve(desktop, "../..");
const destination = resolve(process.env.INIT_CWD ?? process.cwd(), target);
const vendor = join(destination, "vendor");
const output = join(desktop, "release/devkit");
const npm =
  process.env.npm_execpath ??
  join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
const run = (args, cwd, capture = false) =>
  execFileSync(process.execPath, [npm, ...args], {
    cwd,
    stdio: capture ? "pipe" : "inherit",
    encoding: "utf8",
    windowsHide: true,
  });
run(["run", "ui:prepare"], workspace);
run(["run", "build:devkit"], desktop);
await mkdir(output, { recursive: true });
await mkdir(vendor, { recursive: true });
const tarballs = [];
for (const name of ["contracts", "plugin-sdk", "plugin-build", "ui"]) {
  const packed = JSON.parse(
    run(
      ["pack", "--json", "--ignore-scripts", "--pack-destination", output],
      join(workspace, "packages", name),
      true,
    ),
  )[0];
  await cp(join(output, packed.filename), join(vendor, packed.filename));
  tarballs.push(`./vendor/${packed.filename}`);
}
// Explicit tarballs refresh integrity even when the local SDK version is unchanged.
run(
  [
    "install",
    "--save-dev",
    ...tarballs,
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
  ],
  destination,
);
console.log(
  "PAL devkit refreshed; external plugin dependencies and lockfile now use the new tarballs.",
);
