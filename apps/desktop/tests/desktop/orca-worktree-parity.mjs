import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { run } from "node:test";
import { fileURLToPath } from "node:url";
import {
  worktreeCasesBySource,
  sourceCommit,
} from "./orca-functional-cases.mjs";

const [output] = process.argv.slice(2);
assert.ok(output, "Usage: node orca-worktree-parity.mjs <results.json>");
const variants = [...worktreeCasesBySource.values()].flat();
const idsByName = new Map(variants.map(({ id, testName }) => [testName, id]));
const results = [];
const tests = run({
  files: [
    fileURLToPath(
      new URL(
        "../../../../plugins/worktrees/tests/worktrees.test.ts",
        import.meta.url,
      ),
    ),
  ],
  execArgv: ["--import", "tsx"],
  testNamePatterns: [...idsByName.keys()].map(
    (name) => new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
  ),
});
for await (const { type, data } of tests) {
  if (type !== "test:fail" && type !== "test:pass") continue;
  const id = idsByName.get(data.name);
  const error = data.details?.error?.cause ?? data.details?.error;
  if (!id) {
    if (type === "test:fail") console.error(error ?? data.name);
    continue;
  }
  const status = data.skip
    ? "blocked"
    : type === "test:pass"
      ? "passed"
      : "failed";
  results.push({
    id,
    status,
    ...(data.skip ? { missing: String(data.skip) } : {}),
    ...(error ? { error: String(error) } : {}),
  });
  console.log(`${status.toUpperCase()} ${id}`);
}
assert.equal(
  results.length,
  variants.length,
  "Not all registered variants ran",
);
await writeFile(
  output,
  JSON.stringify({ source: sourceCommit, results }, null, 2) + "\n",
);
if (results.some(({ status }) => status === "failed")) process.exitCode = 1;
