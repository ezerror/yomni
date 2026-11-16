import { execFileSync } from "node:child_process";
import { resolve, dirname, join } from "node:path";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [target, ...options] = process.argv.slice(2);
if (
  !target ||
  options.some((option) => option !== "--local") ||
  options.length > 1
)
  throw new Error(
    "Usage: npm run sync:devkit -- <external-plugin-directory> [--local]",
  );
const destination = resolve(process.env.INIT_CWD ?? process.cwd(), target);
const npm =
  process.env.npm_execpath ??
  join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
const packages = ["contracts", "plugin-sdk", "plugin-build", "ui"];
let dependencies = packages.map((name) => `@yomni/${name}@latest`);
if (options.includes("--local")) {
  const workspace = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../..",
  );
  execFileSync(
    process.execPath,
    [join(workspace, "tools/ensure-dev-assets.mjs")],
    {
      cwd: workspace,
      stdio: "inherit",
      windowsHide: true,
    },
  );
  const vendor = join(destination, "vendor/yomni-devkit");
  mkdirSync(vendor, { recursive: true });
  dependencies = packages.map((name) => {
    const result = JSON.parse(
      execFileSync(
        process.execPath,
        [
          npm,
          "pack",
          "--json",
          "--ignore-scripts",
          "--pack-destination",
          vendor,
        ],
        {
          cwd: join(workspace, "packages", name),
          encoding: "utf8",
          windowsHide: true,
        },
      ),
    );
    return join(vendor, result[0].filename);
  });
  // Replace superseded SDK scopes in the target, without touching plugin IDs or metadata.
  const manifestPath = join(destination, "package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  for (const group of [
    "dependencies",
    "devDependencies",
    "optionalDependencies",
    "peerDependencies",
  ])
    for (const scope of ["@yomni", "@anypal"])
      for (const name of packages) delete manifest[group]?.[`${scope}/${name}`];
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
}

execFileSync(
  process.execPath,
  [npm, "install", "--save-dev", ...dependencies, "--no-audit", "--no-fund"],
  { cwd: destination, stdio: "inherit", windowsHide: true },
);
console.log(
  `Yomni devkit dependencies updated from ${options.includes("--local") ? "this checkout" : "npm"}.`,
);
