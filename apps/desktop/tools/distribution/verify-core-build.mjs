// A core-only source tree deliberately has no plugins/ directory. Build tools
// are inherited from the checkout, but no plugin source is copied or compiled.
import {
  cp,
  mkdir,
  readFile,
  writeFile,
  access,
  symlink,
} from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const exec = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const workspace = resolve(root, "../..");
const evidence = join(
  root,
  "artifacts/m1-independent-delivery",
  `core-only-${Date.now()}`,
);
await mkdir(evidence, { recursive: true });
const tree = join(evidence, "source");
await mkdir(tree);
for (const path of [
  "apps/desktop/src",
  "apps/desktop/build",
  "apps/desktop/config",
  "apps/desktop/assets",
  "apps/desktop/skills",
  "apps/desktop/tools",
  "apps/desktop/plugin-packages",
  "apps/desktop/market-source.json",
  "apps/desktop/LICENSE",
  "apps/desktop/package.json",
  "apps/desktop/tsconfig.json",
  "apps/desktop/tsconfig.core.json",
  "apps/desktop/electron.vite.config.ts",
  "packages",
  "tools",
  "package.json",
  "package-lock.json",
]) {
  await mkdir(dirname(join(tree, path)), { recursive: true });
  await cp(join(workspace, path), join(tree, path), {
    recursive: true,
    filter: (source) =>
      !source
        .split(/[\\/]/)
        .some((part) =>
          ["node_modules", "artifacts", "release"].includes(part),
        ),
  });
}
await symlink(
  join(workspace, "node_modules"),
  join(tree, "node_modules"),
  process.platform === "win32" ? "junction" : "dir",
);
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
    cwd: join(tree, "apps/desktop"),
    maxBuffer: 16 * 1024 * 1024,
  });
  await writeFile(join(evidence, "build.txt"), output.stdout + output.stderr);
  const main = await readFile(
    join(tree, "apps/desktop/out/main/index.js"),
    "utf8",
  );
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
