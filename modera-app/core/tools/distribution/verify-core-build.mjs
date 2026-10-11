// A core-only source tree deliberately has no plugins/ directory. Build tools
// are inherited from the checkout, but no plugin source is copied or compiled.
import { cp, mkdir, readFile, writeFile, access } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const exec = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const evidence = join(
  root,
  "artifacts/m1-independent-delivery",
  `core-only-${Date.now()}`,
);
await mkdir(evidence, { recursive: true });
const tree = join(evidence, "source");
await mkdir(tree);
for (const path of [
  "core/apps",
  "core/packages",
  "core/build",
  "core/config",
  "core/tools/plugin-build",
  "package.json",
  "tsconfig.json",
  "tsconfig.core.json",
  "electron.vite.config.ts",
]) {
  await mkdir(dirname(join(tree, path)), { recursive: true });
  await cp(join(root, path), join(tree, path), {
    recursive: true,
    filter: (source) => !source.split(/[\\/]/).includes("node_modules"),
  });
}
try {
  await access(join(tree, "plugins"));
  throw new Error("Unexpected plugins source");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
const npm =
  process.env.npm_execpath ??
  join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
const result = { passed: false, tree, pluginSources: false };
try {
  const output = await exec(process.execPath, [npm, "run", "build"], {
    cwd: tree,
    maxBuffer: 16 * 1024 * 1024,
  });
  await writeFile(join(evidence, "build.txt"), output.stdout + output.stderr);
  const main = await readFile(join(tree, "out/main/index.js"), "utf8");
  if (main.includes("memory_manage") || main.includes("workspace_write"))
    throw new Error("Plugin implementation embedded in host");
  result.passed = true;
} catch (error) {
  await writeFile(
    join(evidence, "build.txt"),
    String(error.stdout ?? "") + String(error.stderr ?? error),
  );
  result.error = String(error.message ?? error);
  process.exitCode = 1;
} finally {
  await writeFile(
    join(evidence, "result.json"),
    JSON.stringify(result, null, 2),
  );
  process.stdout.write(
    `Core-only build ${result.passed ? "passed" : "failed"}: ${evidence}\n`,
  );
}
