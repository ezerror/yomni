import { pluginSourceAliases } from "../workspace-paths.mjs";
import { build } from "esbuild";
import { mkdtemp, unlink, rmdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import electron from "electron";
const dir = await mkdtemp(resolve(".memory-profile-eval-"));
const outfile = join(dir, "profile.cjs");
try {
  await build({
    alias: pluginSourceAliases(),
    entryPoints: ["core/tools/agent-eval/memory-saved-profile.ts"],
    outfile,
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    logLevel: "warning",
  });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  process.exitCode =
    spawnSync(electron, [outfile, ...process.argv.slice(2)], {
      stdio: "inherit",
      env,
      windowsHide: true,
    }).status ?? 1;
} finally {
  await unlink(outfile).catch(() => {});
  await rmdir(dir);
}
