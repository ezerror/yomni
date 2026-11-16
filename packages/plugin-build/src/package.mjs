#!/usr/bin/env node
import { readPluginDescription } from "./package-description.mjs";
import { inferHostRequirements } from "./requirements.mjs";
import { execFileSync } from "node:child_process";
import {
  readFile,
  writeFile,
  mkdir,
  mkdtemp,
  cp,
  rm,
  lstat,
} from "node:fs/promises";
import { dirname, join, resolve, relative, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
const [command = "help", target, ...args] = process.argv.slice(2);
if (command !== "pack" || !target || target.startsWith("-")) {
  console.log(
    "yomni-plugin pack <directory> [--out directory] (standard npm tarball; publishing uses npm publish)",
  );
  process.exit(command === "help" || command === "--help" ? 0 : 1);
}
if (
  args.length % 2 ||
  args.some((value, index) => (index % 2 === 0 ? value !== "--out" : !value))
)
  throw new Error("Unsupported pack option");
const directory = resolve(target),
  output = resolve(args[args.indexOf("--out") + 1] ?? "release/plugin-npm");
const npm = process.env.npm_execpath?.endsWith("npm-cli.js")
  ? process.env.npm_execpath
  : join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
const run = (argv, cwd) =>
  execFileSync(process.execPath, [npm, ...argv], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
const source = await readPluginDescription(directory);
if (source.rawPackage.scripts?.build)
  process.stdout.write(run(["run", "build"], directory));
const description = await readPluginDescription(directory);
const listing = JSON.parse(
  run(["pack", "--dry-run", "--json", "--ignore-scripts"], directory),
)[0];
if (
  description.package.yomni.runtime === "node" &&
  !listing.files.some(
    (file) => file.path === description.manifest.main.replace(/^\.\//, ""),
  )
)
  throw new Error(
    `Build output ${description.manifest.main} is missing from the npm package. Check the build command and package.json files.`,
  );
const staging = await mkdtemp(join(tmpdir(), "yomni-npm-pack-"));
try {
  let bytes = 0;
  for (const file of listing.files) {
    const path = file.path;
    if (
      !path ||
      /[\\:\x00]/.test(path) ||
      path.split("/").some((x) => !x || x === "." || x === "..")
    )
      throw new Error("Invalid npm package member");
    const input = join(directory, path),
      stat = await lstat(input);
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      (bytes += stat.size) > 128 * 1024 * 1024
    )
      throw new Error("Invalid npm package contents");
    const destination = join(staging, path);
    await mkdir(dirname(destination), { recursive: true });
    await cp(input, destination);
  }
  const declaration = join(staging, description.package.yomni.manifest);
  await writeFile(
    declaration,
    JSON.stringify(
      {
        ...description.rawDeclaration,
        requiresHost: inferHostRequirements(directory, description.manifest),
      },
      null,
      2,
    ) + "\n",
  );
  await mkdir(output, { recursive: true });
  const result = JSON.parse(
    run(
      ["pack", "--ignore-scripts", "--json", "--pack-destination", output],
      staging,
    ),
  )[0];
  console.log(
    JSON.stringify(
      {
        id: description.package.yomni.id,
        version: description.package.version,
        package: description.package.name,
        file: join(output, result.filename),
        integrity: result.integrity,
      },
      null,
      2,
    ),
  );
} finally {
  const checked = relative(resolve(tmpdir()), resolve(staging));
  if (!checked || checked.startsWith("..") || isAbsolute(checked))
    throw new Error("Unsafe package staging cleanup");
  await rm(staging, { recursive: true, force: true });
}
