import { mkdir, writeFile, mkdtemp } from "node:fs/promises";
import { resolve, join } from "node:path";
import { cpus, platform, release } from "node:os";
import { performance } from "node:perf_hooks";
import { simpleGit } from "simple-git";
import { WorktreeManager } from "../src/worktrees";

await mkdir("artifacts", { recursive: true });
const root = await mkdtemp(resolve("artifacts", "benchmark-"));
const repo = join(root, "repo");
const sourceAt = process.argv.indexOf("--source");
const source = sourceAt >= 0 ? process.argv[sourceAt + 1] : undefined;
if (source) await simpleGit().clone(resolve(source), repo, ["--no-hardlinks", "--no-checkout"]);
else {
  await mkdir(repo);
  for (let group = 0; group < 8; group++) {
    await mkdir(join(repo, `package-${group}`));
    await Promise.all(Array.from({ length: 500 }, (_, i) => writeFile(join(repo, `package-${group}`, `file-${i}.txt`), `${group}:${i}\n` + "sample-source-line\n".repeat(64))));
  }
  await writeFile(join(repo, "README.md"), "Synthetic checkout fixture\n");
  await simpleGit(repo).init();
  await simpleGit(repo).addConfig("core.autocrlf", "false");
  await simpleGit(repo).addConfig("user.name", "Benchmark"); await simpleGit(repo).addConfig("user.email", "benchmark@example.invalid");
  await simpleGit(repo).add("."); await simpleGit(repo).commit("fixture");
  for (let group = 0; group < 8; group++) {
    await Promise.all(Array.from({ length: 100 }, (_, i) => writeFile(join(repo, `package-${group}`, `file-${i}.txt`), "changed-version\n".repeat(64))));
  }
  await simpleGit(repo).add("."); await simpleGit(repo).commit("change 20 percent of files");
}
const git = simpleGit(repo);
const head = (await git.revparse(["HEAD"])).trim();
const previous = (await git.revparse(["HEAD~1"])).trim();
const tracked = (await git.raw(["ls-tree", "-r", "--name-only", "HEAD"])).trim().split("\n");
const topDirs = (await git.raw(["ls-tree", "-d", "--name-only", "HEAD"])).trim().split("\n").filter(Boolean);
const sparseDir = source ? (topDirs.find(dir => dir.endsWith("plugin-starter")) ?? topDirs[0]!) : "package-0";
const manager = new WorktreeManager(join(root, "state"), join(root, "worktrees"));
const samples: Record<string, number[]> = {};
const rows: unknown[] = [];
const cleanup: (() => Promise<unknown>)[] = [];
const cleanupErrors: string[] = [];
const measure = async (name: string, operation: () => Promise<unknown>) => {
  const start = performance.now(); const value = await operation(); const ms = performance.now() - start;
  (samples[name] ??= []).push(ms);
  await writeFile(join(root, "samples.json"), JSON.stringify(samples, null, 2));
  console.log(`${name}: ${ms.toFixed(2)} ms`);
  return { ms, value };
};
for (let round = 0; round < 3; round++) {
  // Rotate configurations to reduce ordering bias; OS caches are not flushed.
  for (const workers of [1, 4, 0].slice(round).concat([1, 4, 0].slice(0, round))) {
    const target = join(root, `native-${round}-${workers}`);
    await measure(`native-full-workers-${workers}`, () => git.raw(["-c", `checkout.workers=${workers}`, "worktree", "add", "--detach", "--", target, head]));
    await measure(`native-switch-workers-${workers}`, () => simpleGit(target).raw(["-c", `checkout.workers=${workers}`, "checkout", "--detach", previous, "--"]));
    cleanup.push(() => git.raw(["worktree", "remove", "--", target]));
  }
  for (const mode of ["full", "deferred", "sparse"] as const) {
    const result = await measure(`plugin-${mode}`, () => manager.create(repo, { name: `${mode}-${round}`, ref: head, mode, workers: 1, directories: [sparseDir] }));
    const item = result.value as Awaited<ReturnType<WorktreeManager["create"]>>;
    rows.push({ round, mode, totalMs: result.ms, phases: item.timing });
    if (mode === "deferred") await measure("plugin-deferred-materialize", () => manager.materialize(repo, item.id));
    await measure(`plugin-${mode}-switch`, () => manager.checkout(repo, item.id, previous, true));
    cleanup.push(() => manager.remove(repo, item.id));
  }
}
// Cleanup is outside measurements. Preserve diagnostics if Windows holds an open handle.
for (const operation of cleanup) {
  try { await operation(); }
  catch (error) { cleanupErrors.push(error instanceof Error ? error.message : String(error)); }
}
const report = {
  date: new Date().toISOString(), environment: { platform: platform(), release: release(), cpu: cpus()[0]?.model, logicalCpus: cpus().length, git: await git.raw(["--version"]), node: process.version },
  dataset: { source: source ?? "synthetic", head, previous, trackedFiles: tracked.length, sparseDir, changedFiles: (await git.raw(["diff", "--name-only", previous, head])).trim().split("\n").filter(Boolean).length },
  methodology: "3 rounds, new worktree paths, same local object store, rotated worker order, warm OS caches; no dependency install, LFS download or submodule initialization. Plugin timings include validation, lock and metadata I/O. Deferred creation excludes later checkout.",
  results: Object.fromEntries(Object.entries(samples).map(([name, values]) => [name, { samplesMs: values.map(v => +v.toFixed(2)), medianMs: +[...values].sort((a, b) => a - b)[1]!.toFixed(2) }])), phases: rows, cleanupErrors,
};
await writeFile(join(root, "results.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
console.log(`Saved: ${join(root, "results.json")}`);
