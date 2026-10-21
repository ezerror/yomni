// A real npm consumer outside the checkout. Kept separate from fast unit tests:
// dependency installation needs the registry/cache and may take several minutes.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
  cp,
  readdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

import { pluginSourcesRoot, examplePath } from "../workspace-paths.mjs";
// Validate explicit fixture roots before creating a consumer.
examplePath();
const exec = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const npm =
  process.env.npm_execpath ??
  join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
const consumer = await mkdtemp(join(tmpdir(), "modera-independent-"));
const evidence = join(
  root,
  "artifacts/m1-independent-delivery",
  `independent-${Date.now()}`,
);
await mkdir(evidence, { recursive: true });
const results = {
  consumer,
  node: process.version,
  packages: [],
  plugins: [],
  passed: false,
};
async function npmRun(args, cwd, label) {
  try {
    const result = await exec(process.execPath, [npm, ...args], {
      cwd,
      maxBuffer: 16 * 1024 * 1024,
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(([key]) => !/^npm_/i.test(key)),
        ),
        NODE_PATH: "",
      },
    });
    await writeFile(
      join(evidence, label + ".txt"),
      result.stdout + result.stderr,
    );
    return result.stdout;
  } catch (error) {
    await writeFile(
      join(evidence, label + ".txt"),
      String(error.stdout ?? "") + String(error.stderr ?? error),
    );
    throw error;
  }
}
try {
  const tarballs = [];
  for (const name of ["contracts", "plugin-sdk", "plugin-build"]) {
    const info = JSON.parse(
      await npmRun(
        ["pack", "--json", "--pack-destination", consumer],
        join(root, "core/packages", name),
        `pack-${name}`,
      ),
    )[0];
    if (info.files.some((file) => file.path.startsWith("src/")))
      throw new Error("Source leaked in " + name);
    tarballs.push(join(consumer, info.filename));
    results.packages.push({
      name,
      filename: info.filename,
      integrity: info.integrity,
    });
  }
  const targets = [];
  for (const entry of await readdir(pluginSourcesRoot, {
    withFileTypes: true,
  })) {
    if (!entry.isDirectory()) continue;
    const source = join(pluginSourcesRoot, entry.name);
    const metadata = await readFile(join(source, "package.json"), "utf8")
      .then(JSON.parse)
      .catch((error) => {
        if (error.code === "ENOENT") return {};
        throw error;
      });
    if (metadata.pal) targets.push({ id: metadata.pal.id, source });
  }
  targets.push({
    id: "example.pass-through-agent",
    source: examplePath("pass-through-agent"),
  });
  for (const { id, source } of targets) {
    let pkg;
    try {
      pkg = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
    } catch {
      continue;
    }
    const target = join(consumer, id);
    await mkdir(target);
    await cp(source, target, {
      recursive: true,
      filter: (path) =>
        !relative(source, path)
          .split(/[\\/]/)
          .some((part) =>
            [".git", "node_modules", "dist", "release", ".test-cache"].includes(
              part,
            ),
          ),
    });
    // Each plugin gets its own install, not a shared workspace or NODE_PATH.
    await npmRun(
      ["install", "--ignore-scripts", "--no-audit", "--no-fund", ...tarballs],
      target,
      `install-${id}`,
    );
    const from = createRequire(join(target, "package.json"));
    const scope = pkg.devDependencies?.["@pal/plugin-sdk"] ? "@pal" : "@modera";
    for (const name of [`${scope}/plugin-sdk`, `${scope}/plugin-build`]) {
      const resolved = from.resolve(name);
      const inside = relative(target, resolved);
      if (inside.startsWith("..") || isAbsolute(inside))
        throw new Error(`Consumer borrowed ${name}: ${resolved}`);
    }
    await npmRun(["run", "build"], target, `build-${id}`);
    // The host's TypeScript binary is only the test driver. All type imports
    // resolve from the external consumer, without monorepo path mappings.
    const checked = await exec(
      process.execPath,
      [
        join(root, "node_modules/typescript/bin/tsc"),
        "--project",
        join(target, "tsconfig.json"),
      ],
      {
        cwd: target,
        env: {
          ...Object.fromEntries(
            Object.entries(process.env).filter(([key]) => !/^npm_/i.test(key)),
          ),
          NODE_PATH: "",
        },
      },
    );
    await writeFile(
      join(evidence, `types-${id}.txt`),
      checked.stdout + checked.stderr,
    );
    const info = JSON.parse(
      await npmRun(
        ["pack", "--json", "--pack-destination", consumer],
        target,
        `pack-plugin-${id}`,
      ),
    )[0];
    results.plugins.push({
      id,
      target,
      filename: info.filename,
      integrity: info.integrity,
    });
    process.stdout.write(`independent build/types/pack passed: ${id}\n`);
  }
  results.passed =
    results.plugins.length === targets.length &&
    results.plugins.some((plugin) => plugin.id === "pal.default-agent") &&
    results.plugins.some(
      (plugin) => plugin.id === "example.pass-through-agent",
    );
  if (!results.passed)
    throw new Error("Expected every first-party plugin and the Agent example");
} catch (error) {
  results.error = String(error.message ?? error);
  if (error.stdout) results.stdout = String(error.stdout);
  if (error.stderr) results.stderr = String(error.stderr);
  process.exitCode = 1;
} finally {
  await writeFile(
    join(evidence, "result.json"),
    JSON.stringify(results, null, 2),
  );
  process.stdout.write(
    `Independent build evidence: ${evidence}\nConsumer retained: ${consumer}\n`,
  );
}
