import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pluginsRoot, examplesRoot } from "./workspace-paths.mjs";
process.env.YOMNI_PLUGINS_DIR = pluginsRoot;
process.env.YOMNI_EXAMPLES_DIR = examplesRoot;
const build = spawnSync(
  process.execPath,
  [resolve("tools/plugin-build/build.mjs")],
  { stdio: "inherit", windowsHide: true },
);
if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status ?? 1);
const result = spawnSync(
  process.execPath,
  [resolve("tools/test-host.mjs"), ...process.argv.slice(2)],
  {
    stdio: "inherit",
    windowsHide: true,
    env: { ...process.env, YOMNI_INTEGRATION: "1" },
  },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
