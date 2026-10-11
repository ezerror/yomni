import { cp, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve, dirname, join } from "node:path";
const target = process.argv[2];
if (!target)
  throw new Error("Usage: npm run sync:devkit -- <plugin-repository>");
const vendor = resolve(target, "vendor");
const npmCandidate = process.env.npm_execpath;
const npm =
  npmCandidate && existsSync(npmCandidate)
    ? npmCandidate
    : join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
const cache = resolve("release/npm-cache");
const run = (args) =>
  execFileSync(process.execPath, [npm, ...args, "--cache", cache], {
    stdio: "inherit",
    shell: false,
  });
run(["run", "build:devkit"]);
await mkdir("release/devkit", { recursive: true });
run([
  "pack",
  "./core/packages/contracts",
  "./core/packages/plugin-sdk",
  "./core/packages/plugin-build",
  "--pack-destination",
  "release/devkit",
  "--silent",
]);
await mkdir(vendor, { recursive: true });
for (const name of ["contracts", "plugin-sdk", "plugin-build"])
  await cp(
    `release/devkit/modera-${name}-0.1.0.tgz`,
    join(vendor, `modera-${name}-0.1.0.tgz`),
  );
// Explicit tarball arguments refresh integrity even when an unpublished SDK keeps its version.
execFileSync(
  process.execPath,
  [
    npm,
    "install",
    "--save-dev",
    ...["contracts", "plugin-sdk", "plugin-build"].map(
      (name) => `./vendor/modera-${name}-0.1.0.tgz`,
    ),
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--cache",
    cache,
  ],
  {
    cwd: resolve(target),
    stdio: "inherit",
    shell: false,
    env: Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !/^npm_/i.test(key)),
    ),
  },
);
console.log(
  "Devkit refreshed; plugin dependencies and lockfile now use the new tarballs.",
);
