import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
if (!process.env.MODERA_PLUGINS_DIR || !process.env.MODERA_EXAMPLES_DIR)
  throw new Error("Set MODERA_PLUGINS_DIR and MODERA_EXAMPLES_DIR");
const build = spawnSync(
  process.execPath,
  [resolve("core/tools/plugin-build/build.mjs")],
  { stdio: "inherit", windowsHide: true },
);
if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status ?? 1);
const result = spawnSync(
  process.execPath,
  [resolve("node_modules/vitest/vitest.mjs"), "run", ...process.argv.slice(2)],
  {
    stdio: "inherit",
    windowsHide: true,
    env: { ...process.env, MODERA_INTEGRATION: "1" },
  },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
