import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout } from "node:timers/promises";
import { simpleGit } from "simple-git";
import { WorktreeManager } from "../src/worktrees";

const source = process.argv[2];
if (!source) throw new Error("Usage: tsx tools/benchmark-stable.ts <source repository>");
await mkdir("artifacts", { recursive: true });
const root = await mkdtemp(resolve("artifacts", "stable-"));
const repo = join(root, "repo");
await simpleGit().clone(resolve(source), repo, ["--no-hardlinks", "--no-checkout"]);
const git = simpleGit(repo);
const head = (await git.revparse(["HEAD"])).trim();
const previous = (await git.revparse(["HEAD~1"])).trim();
const manager = new WorktreeManager(join(root, "state"), join(root, "worktrees"));
const targets = [];
for (const workers of [1, 4, 0]) {
  const native = join(root, `native-${workers}`);
  await git.raw(["worktree", "add", "--detach", "--", native, head]);
  const item = await manager.create(repo, { name: "stable", ref: head, mode: "full", workers });
  targets.push({ workers, native, item });
}
await setTimeout(2000);
const samples: Record<string, number[]> = {};
for (let round = 0; round < 3; round++) {
  for (const { workers, native, item } of targets) {
    const ref = round % 2 === 0 ? previous : head;
    for (const [name, run] of [
      [`native-${workers}`, () => simpleGit(native).raw(["-c", `checkout.workers=${workers}`, "checkout", "--detach", ref, "--"])],
      [`plugin-${workers}`, () => manager.checkout(repo, item.id, ref, true)],
    ] as const) {
      const start = performance.now(); await run();
      (samples[name] ??= []).push(+(performance.now() - start).toFixed(2));
    }
  }
}
const report = { source, head, previous, methodology: "Create all trees first, wait 2 seconds, then 3 alternating checkouts. Plugin includes ownership/status checks. Native Git is raw checkout. Warm caches; no creation time included.", results: Object.fromEntries(Object.entries(samples).map(([name, values]) => [name, { samplesMs: values, medianMs: [...values].sort((a, b) => a - b)[1] }])) };
await writeFile(join(root, "results.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2)); console.log(`Saved: ${join(root, "results.json")}`);
for (const { native, item } of targets) { await git.raw(["worktree", "remove", "--", native]); await manager.remove(repo, item.id); }
