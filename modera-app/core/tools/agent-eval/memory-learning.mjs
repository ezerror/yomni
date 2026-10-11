import { pluginSourceAliases } from "../workspace-paths.mjs";
import { pluginPath } from "../workspace-paths.mjs";
import { build } from "esbuild";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve, join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
const directory = await mkdtemp(resolve(".memory-learning-eval-"));
try {
  const entry = join(directory, "runner.cjs");
  const worker = join(directory, "database.worker.cjs");
  const sourceEntry = process.argv.includes("--semantic-recall")
    ? "core/tools/agent-eval/memory-semantic.ts"
    : process.argv.includes("--skill-reuse")
      ? "core/tools/agent-eval/memory-skill.ts"
      : "core/tools/agent-eval/memory-learning.ts";
  for (const [source, outfile] of [
    [sourceEntry, entry],
    [pluginPath("memory/src/database.worker.ts"), worker],
  ]) {
    await build({
      alias: pluginSourceAliases(),
      entryPoints: [source],
      outfile,
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["better-sqlite3"],
      logLevel: "warning",
    });
  }
  const hash = createHash("sha256")
    .update(await readFile(entry))
    .update(await readFile(worker))
    .digest("hex");
  process.exitCode =
    spawnSync(process.execPath, [entry, ...process.argv.slice(2)], {
      stdio: "inherit",
      env: {
        ...process.env,
        MODERA_EVAL_RESOURCE_PATH: directory,
        MODERA_EVAL_BUNDLE_HASH: hash,
        MODERA_EVAL_SOURCE_COMMIT: execFileSync("git", ["rev-parse", "HEAD"], {
          encoding: "utf8",
        }).trim(),
      },
    }).status ?? 1;
} finally {
  await rm(directory, { recursive: true, force: true });
}
