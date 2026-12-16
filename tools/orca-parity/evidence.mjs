import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import {
  backendCasesBySource, desktopCasesBySource, sourceCommit,
} from "../../apps/desktop/tests/desktop/orca-functional-cases.mjs";
import {
  mirroredCasesBySource, readOrcaInventory,
} from "../../apps/desktop/tests/desktop/orca-mirrored-suites.mjs";

const readJson = async file => JSON.parse(await readFile(file, "utf8"));
const statuses = ["passed", "partial", "failed", "blocked"];

export async function readFunctionalEvidence(rows, repoRoot, evidenceFiles, orcaRoot) {
  if (!evidenceFiles.length) return new Map();
  const git = (...args) => execFileSync("git", ["-C", orcaRoot, ...args], {
    windowsHide: true, encoding: "utf8",
  }).trim();
  assert.equal(git("rev-parse", "HEAD"), sourceCommit, "Different Orca revision");
  assert.equal(git("diff", "--name-only", "HEAD", "--"), "", "Orca has tracked changes");
  return collectFunctionalEvidence(rows, repoRoot, evidenceFiles);
}

// The desktop inventory has a different denominator from the source catalog.
// Join by declaration identity, never by row number or fuzzy title similarity.
export async function collectFunctionalEvidence(rows, repoRoot, evidenceFiles) {
  const inventory = await readOrcaInventory(join(repoRoot, "apps/desktop/tests/desktop/orca-source-inventory.jsonl"));
  assert.equal(inventory.summary.source, sourceCommit, "Different inventory revision");
  const mappings = new Map();
  for (const [key, variants] of [...backendCasesBySource, ...desktopCasesBySource, ...mirroredCasesBySource(inventory)]) {
    mappings.set(key, [...(mappings.get(key) ?? []), ...variants]);
  }
  const index = new Map();
  for (const { file, cases, performance } of inventory.index) {
    for (const { line, name } of cases) index.set(file + ":" + line, { name, performance });
  }
  assert.equal(index.size, inventory.summary.counts.namedCases, "Incomplete inventory");
  const observations = new Map();
  for (const path of new Set(evidenceFiles.map(file => resolve(file)))) {
    const report = await readJson(path);
    assert.equal(report.source, sourceCommit, "Different report revision");
    assert.equal(report.sourceDefinitions, index.size, "Wrong source count");
    assert.equal(report.rows.length, index.size, "Truncated functional report");
    const runs = new Map();
    const seen = new Set();
    for (const row of report.rows) {
      const definition = index.get(row.source);
      assert(definition && definition.name === row.name, "Unknown declaration " + row.source);
      assert(!seen.has(row.source), "Duplicate declaration " + row.source);
      seen.add(row.source);
      const variants = mappings.get(row.source);
      if (!variants || definition.performance) {
        assert(!row.variants.some(v => statuses.includes(v.status)), "Unmapped result " + row.source);
        continue;
      }
      assert.deepEqual(row.variants.map(v => v.id), variants.map(v => v.id), "Mismatched variants " + row.source);
      for (const [i, entry] of row.variants.entries()) {
        const mapped = variants[i];
        if (!statuses.includes(entry.status)) {
          assert(["not-run", "not-migrated", "candidate"].includes(entry.status) && !entry.evidence,
            "Unexpected status for " + mapped.id);
          continue;
        }
        assert(mapped.migrated && entry.migrated && entry.evidence, "Missing evidence for " + mapped.id);
        // Only read companion results next to the explicitly selected report.
        const runFile = resolve(entry.evidence);
        assert(dirname(runFile) === dirname(path) && basename(runFile).endsWith("-results.json"),
          "Expected a sibling results file for " + mapped.id);
        if (!runs.has(runFile)) runs.set(runFile, await readRun(runFile));
        const result = runs.get(runFile).get(mapped.id);
        assert(result && result.status === entry.status, "Unconfirmed result for " + mapped.id);
        if (entry.status === "passed") assert(!mapped.missing && !result.missing && !result.error,
          "Incomplete variant reported as passed " + mapped.id);
        if (mapped.id.startsWith("source-suite-")) verifyChecks(result);
        const prior = observations.get(mapped.id) ?? [];
        prior.push({ status: entry.status, path: relative(repoRoot, path).replaceAll("\\", "/"),
          missing: result.missing ?? mapped.missing });
        observations.set(mapped.id, prior);
      }
    }
  }

  const evidence = new Map();
  const catalog = Map.groupBy(rows, row => row.file + ":" + row.line);
  for (const [key, variants] of mappings) {
    const recorded = variants.flatMap(({ id }) => observations.get(id) ?? []);
    if (!recorded.some(run => run.status !== "blocked")) continue;
    const matches = catalog.get(key);
    if (!matches) continue;
    assert(matches.length === 1 && matches[0].title === index.get(key)?.name, "Ambiguous or stale catalog entry " + key);
    const passed = variants.filter(({ id }) => {
      const attempts = observations.get(id);
      return attempts?.length && attempts.every(run => run.status === "passed");
    }).length;
    const status = recorded.some(run => run.status === "failed") ? "failed" :
      passed === variants.length ? "passed" : "partial";
    const source = [...new Set(recorded.map(run => run.path))].join(", ");
    const kind = variants.every(v => v.id.startsWith("source-suite-")) ? "镜像原测" : "行为对照";
    const id = matches[0].id;
    assert(!evidence.has(id), "Duplicate catalog ID " + id);
    const limitations = [...new Set(recorded.map(r => r.missing).filter(value => typeof value === "string"))];
    evidence.set(id, { status, source, limitations,
      note: kind + "，完整通过 " + passed + "/" + variants.length + " 个变体，" + key });
  }
  return evidence;
}

async function readRun(file) {
  const run = await readJson(file);
  assert.equal(run.source, sourceCommit, "Different results revision");
  const results = new Map();
  for (const result of run.results) {
    assert(!results.has(result.id), "Duplicate result " + result.id);
    results.set(result.id, result);
  }
  return results;
}

function verifyChecks(result) {
  const checks = result.checks;
  assert(Array.isArray(checks) && checks.every(check => check.title.startsWith("[" + result.id + "] ")),
    "Mismatched mirrored checks " + result.id);
  const passed = checks.filter(check => check.status === "passed").length;
  const status = checks.some(check => check.status === "failed") ? "failed" :
    !passed ? "blocked" : passed === checks.length ? "passed" : "partial";
  assert.equal(result.status, status, "Incorrect mirror status " + result.id);
}
