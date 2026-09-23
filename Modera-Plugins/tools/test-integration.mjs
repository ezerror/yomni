import { spawnSync } from "node:child_process";
if (!process.env.MODERA_HOST_DIR)
  throw new Error("Set MODERA_HOST_DIR to the host checkout");
const result = spawnSync(
  process.execPath,
  ["node_modules/vitest/vitest.mjs", "run", ...process.argv.slice(2)],
  {
    stdio: "inherit",
    windowsHide: true,
    env: { ...process.env, MODERA_INTEGRATION: "1" },
  },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
