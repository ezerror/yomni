import { pluginsRoot } from "../workspace-paths.mjs";
import { build } from "esbuild";
import { mkdir, mkdtemp, unlink, rmdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
const artifactRoot = join(process.cwd(), "artifacts", "agent-eval");
await mkdir(artifactRoot, { recursive: true });
const dir = await mkdtemp(join(artifactRoot, ".coding-"));
const outfile = join(dir, "coding.cjs");
try {
  await build({
    alias: pluginsRoot ? { "@modera-fixtures": pluginsRoot } : {},
    entryPoints: ["core/tools/agent-eval/coding.ts"],
    outfile,
    bundle: true,
    external: ["@vscode/ripgrep"],
    platform: "node",
    format: "cjs",
    logLevel: "warning",
  });
  const bundleHash = createHash("sha256")
    .update(await readFile(outfile))
    .digest("hex");
  process.exitCode =
    spawnSync(process.execPath, [outfile, ...process.argv.slice(2)], {
      stdio: "inherit",
      env: { ...process.env, MODERA_EVAL_BUNDLE_HASH: bundleHash },
    }).status ?? 1;
} finally {
  await unlink(outfile).catch(() => {});
  await rmdir(dir);
}
