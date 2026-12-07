import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { firstBatch } from "./orca-batch-cases.mjs";
import {
  backendCasesBySource,
  desktopCasesBySource,
  sourceCommit,
} from "./orca-functional-cases.mjs";

const [inventoryPath, reportPath, ...runPaths] = process.argv.slice(2);
if (!inventoryPath || !reportPath)
  throw Error(
    "Usage: node orca-functional-report.mjs <ORCA audit index.json> <report.json> [<results.json>...]",
  );

const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
const inventory = inventoryPath.endsWith(".jsonl")
  ? await readInventoryLines(inventoryPath)
  : await readJson(inventoryPath);
assert.equal(inventory.summary.source, sourceCommit, "ORCA inventory revision");
const casesBySource = new Map(backendCasesBySource);
for (const [source, variants] of desktopCasesBySource) {
  casesBySource.set(source, [
    ...(casesBySource.get(source) ?? []),
    ...variants,
  ]);
}
const variantsById = new Map(
  [...casesBySource.values()].flat().map((variant) => [variant.id, variant]),
);
assert.equal(
  variantsById.size,
  [...casesBySource.values()].reduce(
    (count, variants) => count + variants.length,
    0,
  ),
  "Mapped Yomni case IDs must be unique",
);
const evidence = new Map();
for (const path of runPaths) {
  const run = await readJson(path);
  assert.equal(
    run.source,
    sourceCommit,
    "Results reference a different ORCA revision",
  );
  for (const result of run.results) {
    if (result.id === "desktop-setup") continue;
    assert.ok(
      variantsById.get(result.id)?.migrated,
      `Unknown migrated test: ${result.id}`,
    );
    assert.ok(
      ["passed", "failed", "blocked", "partial"].includes(result.status),
      `Unknown test result: ${result.status}`,
    );
    evidence.set(result.id, { ...result, evidence: path });
  }
}

const seen = new Set();
const rows = inventory.index.flatMap(({ file, performance, cases }) =>
  cases.map(({ line, kind, name, mode }) => {
    const key = `${file}:${line}`;
    const variants = casesBySource.get(key);
    if (variants) seen.add(key);
    return {
      source: key,
      name,
      kind,
      ...(mode?.length ? { mode } : {}),
      scope: performance ? "performance" : "functional",
      variants: (variants ?? [{}]).map((variant) => ({
        ...variant,
        status: performance
          ? "performance-deferred"
          : variant.migrated
            ? "not-run"
            : variant.candidate
              ? "candidate"
              : "not-migrated",
        ...evidence.get(variant.id),
      })),
    };
  }),
);
assert.equal(
  rows.length,
  inventory.summary.counts.namedCases,
  "ORCA case inventory was truncated",
);
assert.equal(
  seen.size,
  casesBySource.size,
  "One or more mappings do not match the ORCA inventory",
);

const totals = {};
for (const row of rows)
  for (const { status } of row.variants)
    totals[status] = (totals[status] ?? 0) + 1;
const executed = new Set(["passed", "partial", "failed"]);
const summarize = (scope) => {
  const run = scope.filter(({ variants }) =>
    variants.some(({ status }) => executed.has(status)),
  );
  const fullyPassed = run.filter(({ variants }) =>
    variants.every(({ status }) => status === "passed"),
  ).length;
  const failed = run.filter(({ variants }) =>
    variants.some(({ status }) => status === "failed"),
  ).length;
  return {
    sourceDefinitions: scope.length,
    executed: run.length,
    fullyPassed,
    partiallyPassed: run.length - fullyPassed - failed,
    failed,
  };
};
const functionalRows = rows.filter(({ scope }) => scope === "functional");
const functional = summarize(functionalRows);
const batch = Object.fromEntries(
  Object.entries(firstBatch).map(([group, prefixes]) => {
    const scope = functionalRows.filter(({ source }) =>
      prefixes.some((prefix) => source.startsWith(prefix)),
    );
    return [group, summarize(scope)];
  }),
);
await writeFile(
  reportPath,
  JSON.stringify(
    {
      source: sourceCommit,
      sourceDefinitions: rows.length,
      functional,
      totals,
      batch,
      rows,
    },
    null,
    2,
  ) + "\n",
);
console.log(
  JSON.stringify({ sourceDefinitions: rows.length, functional, totals, batch }),
);

async function readInventoryLines(path) {
  const content = await readFile(path, "utf8");
  const [summary, ...index] = content
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
  return { summary, index };
}
