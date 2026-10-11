import { pluginSourceAliases } from "../workspace-paths.mjs";
import { build } from "esbuild";
import { mkdtemp, readFile, unlink, rmdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve, join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
const dir = await mkdtemp(resolve(".memory-eval-"));
const outfile = join(dir, "memory.cjs");
try {
  await build({
    alias: pluginSourceAliases(),
    entryPoints: ["core/tools/agent-eval/memory.ts"],
    outfile,
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["better-sqlite3"],
    logLevel: "warning",
  });
  const bundleHash = createHash("sha256")
    .update(await readFile(outfile))
    .digest("hex");
  const sourceCommit = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  process.exitCode =
    spawnSync(process.execPath, [outfile, ...process.argv.slice(2)], {
      stdio: "inherit",
      env: {
        ...process.env,
        MODERA_EVAL_BUNDLE_HASH: bundleHash,
        MODERA_EVAL_SOURCE_COMMIT: sourceCommit,
      },
    }).status ?? 1;
} finally {
  await unlink(outfile).catch(() => {});
  await rmdir(dir);
}
