import { readFile } from "node:fs/promises";
import { join, dirname, basename } from "node:path";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { buildPlugin } from "../../../../packages/plugin-build/dist/build.mjs";

/** Source integration builds must include plugin-owned frontend and asset steps. */
export async function buildSourcePlugin(directory) {
  const pkg = JSON.parse(
    await readFile(join(directory, "package.json"), "utf8"),
  );
  if (!pkg.scripts?.build || pkg.scripts.build === "yomni-plugin-build .") {
    return buildPlugin(directory);
  }
  const configured = process.env.npm_execpath;
  const npm =
    configured && basename(configured) !== "npx-cli.js"
      ? configured
      : join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
  if (!npm || !existsSync(npm)) {
    throw new Error(
      "Custom plugin builds require npm run test:integration or npm run build:plugins",
    );
  }
  const result = spawnSync(process.execPath, [npm, "run", "build"], {
    cwd: directory,
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Plugin build failed: ${directory}`);
}
