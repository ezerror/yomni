import { pluginsRoot } from "../workspace-paths.mjs";
import { build } from "esbuild";
import { mkdtemp, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
const dir = await mkdtemp(join(tmpdir(), "modera-live-eval-"));
const outfile = join(dir, "live.cjs");
try {
  await build({
    alias: pluginsRoot ? { "@modera-fixtures": pluginsRoot } : {},
    entryPoints: ["core/tools/agent-eval/live.ts"],
    outfile,
    bundle: true,
    platform: "node",
    format: "cjs",
    logLevel: "warning",
  });
  process.exitCode =
    spawnSync(process.execPath, [outfile], { stdio: "inherit" }).status ?? 1;
} finally {
  await unlink(outfile).catch(() => {});
  await rmdir(dir);
}
