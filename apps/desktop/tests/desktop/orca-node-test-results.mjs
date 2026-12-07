import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { run } from "node:test";
import { fileURLToPath } from "node:url";
import { sourceCommit } from "./orca-functional-cases.mjs";

export async function runOrcaNodeTests(
  cases,
  testFile,
  execArgv = [],
  output = process.argv[2],
) {
  assert.ok(output, `Usage: node ${basename(process.argv[1])} <results.json>`);
  const variants = [...cases.values()].flat();
  const byName = new Map(
    variants.map((variant) => [variant.testName, variant]),
  );
  const results = [];
  const tests = run({
    files: [fileURLToPath(testFile)],
    execArgv,
    testNamePatterns: [...byName.keys()].map(
      (name) => new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
    ),
  });
  for await (const { type, data } of tests) {
    if (type !== "test:fail" && type !== "test:pass") continue;
    const variant = byName.get(data.name);
    const error = data.details?.error?.cause ?? data.details?.error;
    if (!variant) {
      if (type === "test:fail") console.error(error ?? data.name);
      continue;
    }
    const missing = data.skip ? String(data.skip) : variant.missing;
    const status = data.skip
      ? "blocked"
      : type === "test:fail"
        ? "failed"
        : missing
          ? "partial"
          : "passed";
    results.push({
      id: variant.id,
      status,
      ...(missing ? { missing } : {}),
      ...(error ? { error: String(error) } : {}),
    });
    console.log(`${status.toUpperCase()} ${variant.id}`);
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
  return results;
}
