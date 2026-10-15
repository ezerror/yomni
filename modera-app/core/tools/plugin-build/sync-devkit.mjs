import { cp, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve, dirname, join } from "node:path";
import { stagePalDevkit } from "./stage-pal-devkit.mjs";
const target = process.argv[2];
if (!target)
  throw new Error("Usage: npm run sync:devkit -- <plugin-repository>");
const vendor = resolve(target, "vendor");
const pal = process.argv.includes("--pal");
const brand = pal ? "pal" : "modera";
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
const packages = pal
  ? await stagePalDevkit(
      [
        resolve("core/packages/contracts"),
        resolve("core/packages/plugin-sdk"),
        resolve("core/packages/plugin-build"),
        resolve("../modera-ui"),
      ],
      resolve("release/brand-packages"),
    )
  : [
      "./core/packages/contracts",
      "./core/packages/plugin-sdk",
      "./core/packages/plugin-build",
    ];
run(["pack", ...packages, "--pack-destination", "release/devkit", "--silent"]);
await mkdir(vendor, { recursive: true });
const names = [
  "contracts",
  "plugin-sdk",
  "plugin-build",
  ...(pal ? ["ui"] : []),
];
for (const name of names)
  await cp(
    `release/devkit/${brand}-${name}-0.1.0.tgz`,
    join(vendor, `${brand}-${name}-0.1.0.tgz`),
  );
// Explicit tarball arguments refresh integrity even when an unpublished SDK keeps its version.
execFileSync(
  process.execPath,
  [
    npm,
    "install",
    "--save-dev",
    ...names.map((name) => `./vendor/${brand}-${name}-0.1.0.tgz`),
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
