import { pluginsRoot } from "../workspace-paths.mjs";
import { build } from "esbuild";
import { mkdtemp, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const directory = await mkdtemp(join(tmpdir(), "modera-agent-eval-"));
const outfile = join(directory, "evaluation.cjs");
try {
  await build({
    alias: pluginsRoot ? { "@modera-fixtures": pluginsRoot } : {},
    entryPoints: ["core/tools/agent-eval/scenarios.ts"],
    outfile,
    bundle: true,
    platform: "node",
    format: "cjs",
    logLevel: "warning",
  });
  const result = spawnSync(process.execPath, [outfile], {
    stdio: "inherit",
    cwd: process.cwd(),
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await unlink(outfile).catch(() => {});
  await rmdir(directory);
}
