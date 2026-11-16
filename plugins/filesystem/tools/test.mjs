import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const host = resolve(root, "../../apps/desktop");
const runner = createRequire(import.meta.url).resolve("vitest/vitest.mjs");
if (!existsSync(runner))
  throw new Error(
    "Filesystem tests require the prepared Yomni workspace; run npm run setup in yomni first.",
  );
const args = process.argv.slice(2);
const integration = args[0] === "--integration";
if (integration) args.shift();
const files = integration
  ? [
      "tests/prepared-tools.test.ts",
      "tests/plugin-localization-diff.test.ts",
      "tests/coding-tool-combination.test.ts",
      "tests/tool-registry.test.ts",
      "tests/plugin-standalone.test.ts",
      "tests/tool-images.test.ts",
    ]
  : [relative(host, join(root, "tests"))];
execFileSync(process.execPath, [join(root, "tools/build.mjs")], {
  cwd: root,
  stdio: "inherit",
  windowsHide: true,
});
execFileSync(
  process.execPath,
  [
    runner,
    "run",
    "--config",
    join(host, "tests/integration/filesystem/vitest.config.mjs"),
    ...files,
    ...args,
  ],
  {
    cwd: host,
    stdio: "inherit",
    windowsHide: true,
    env: { ...process.env, YOMNI_PLUGINS_DIR: resolve(root, "..") },
  },
);
