import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cp, mkdir, readFile, writeFile, access } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareIndependentPlugin } from "./prepare-independent-plugin.mjs";

const exec = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const gh = process.env.MODERA_GH_COMMAND || "gh";
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Run through npm run sync:plugin-repositories");
const output = join(root, "artifacts/independent-repositories");
await mkdir(output, { recursive: true });
const devkit = join(root, "artifacts/independent-devkit");
await mkdir(devkit, { recursive: true });
await exec(
  process.execPath,
  [npm, "--prefix", "modera-app", "run", "build:devkit"],
  { cwd: root },
);
const map = {};
for (const name of ["contracts", "plugin-sdk", "plugin-build", "ui"]) {
  const directory =
    name === "ui"
      ? join(root, "modera-ui")
      : join(root, "modera-app/core/packages", name);
  const pkg = JSON.parse(
    await readFile(join(directory, "package.json"), "utf8"),
  );
  await exec(
    process.execPath,
    [npm, "pack", "--pack-destination", devkit, "--silent"],
    { cwd: directory },
  );
  map[pkg.name] = join(devkit, `modera-${name}-${pkg.version}.tgz`);
}
const registry = JSON.parse(
  await readFile(
    join(root, "modera-app/core/config/official-plugins.json"),
    "utf8",
  ),
);
const refresh = process.argv.includes("--refresh-tooling");
const previous =
  process.argv.includes("--only-failed") || refresh
    ? JSON.parse(await readFile(join(output, "results.json"), "utf8"))
    : [];
const results = refresh ? [] : previous.filter((item) => item.passed);
for (const { directory: name, repository } of registry.plugins) {
  const target = join(output, `plugin-${name}`);
  if (results.some((item) => item.repository === repository)) continue;
  const log = [];
  try {
    console.log(`Preparing ${repository}`);
    try {
      await readFile(join(target, "package.json"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      const helper = `!"${gh.replaceAll("\\", "/")}" auth git-credential`;
      await exec("git", [
        "-c",
        "credential.helper=",
        "-c",
        `credential.helper=${helper}`,
        "clone",
        `https://github.com/${repository}.git`,
        target,
      ]);
      await exec(
        "git",
        ["remote", "set-url", "origin", `https://github.com/${repository}.git`],
        { cwd: target },
      );
    }
    await prepareIndependentPlugin(target, map);
    if (
      name === "thoughtdag" &&
      (await access(
        join(root, "modera-plugins/plugins/thoughtdag/upstream"),
      ).then(
        () => true,
        () => false,
      ))
    ) {
      await cp(
        join(root, "modera-plugins/plugins/thoughtdag/upstream"),
        join(target, "upstream"),
        {
          recursive: true,
          filter: (path) =>
            !["node_modules", ".git", "dist", ".env"].includes(
              path.split(/[\\/]/).at(-1),
            ) && !path.split(/[\\/]/).at(-1).startsWith(".env."),
        },
      );
      const ignore = await readFile(join(target, ".gitignore"), "utf8");
      await writeFile(
        join(target, ".gitignore"),
        ignore + "\n/upstream/node_modules/\n/upstream/dist/\n",
      );
    }
    const pkg = JSON.parse(
      await readFile(join(target, "package.json"), "utf8"),
    );
    const vendorSpecs = Object.values({
      ...pkg.dependencies,
      ...pkg.devDependencies,
    }).filter((spec) => spec.startsWith("file:vendor/"));
    const steps = refresh
      ? [
          [
            "install",
            "--package-lock-only",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            ...vendorSpecs,
          ],
        ]
      : [
          [
            "install",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            ...vendorSpecs,
          ],
          ["run", "build"],
          ["run", "pack"],
        ];
    if (
      refresh &&
      !previous.find((item) => item.repository === repository)?.passed
    )
      throw new Error("Cannot refresh unverified plugin tooling");
    for (const args of steps) {
      const result = await exec(process.execPath, [npm, ...args], {
        cwd: target,
        maxBuffer: 32 * 1024 * 1024,
      });
      log.push(result.stdout, result.stderr);
    }
    if (process.argv.includes("--push")) {
      await exec(
        "git",
        ["add", "package.json", "package-lock.json", ".gitignore", "vendor"],
        { cwd: target },
      );
      if (name === "thoughtdag")
        await exec("git", ["add", "upstream"], { cwd: target });
      const diff = await exec("git", ["diff", "--cached", "--stat"], {
        cwd: target,
      });
      if (diff.stdout.trim())
        await exec(
          "git",
          [
            "commit",
            "-m",
            "build(plugin): configure standalone build and keyless release",
          ],
          { cwd: target },
        );
      const helper = `!"${gh.replaceAll("\\", "/")}" auth git-credential`;
      await exec(
        "git",
        [
          "-c",
          "credential.helper=",
          "-c",
          `credential.helper=${helper}`,
          "push",
          "origin",
          "HEAD:main",
        ],
        { cwd: target },
      );
    }
    results.push({
      repository,
      passed: true,
      pushed: process.argv.includes("--push"),
    });
    console.log(`Verified ${repository}`);
  } catch (error) {
    log.push(error.stdout || "", error.stderr || "", String(error));
    results.push({ repository, passed: false, error: String(error) });
    console.log(`Failed ${repository}: ${error.message.split("\n")[0]}`);
  }
  await writeFile(
    join(output, `plugin-${name}.log`),
    `\nRun ${new Date().toISOString()}\n` + log.join("\n"),
    { flag: "a" },
  );
  await writeFile(
    join(output, "results.json"),
    JSON.stringify(results, null, 2) + "\n",
  );
}
if (results.some((result) => !result.passed)) process.exitCode = 1;
