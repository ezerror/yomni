import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { backendCasesBySource, sourceCommit } from "../../apps/desktop/tests/desktop/orca-functional-cases.mjs";
import { mirroredCasesBySource } from "../../apps/desktop/tests/desktop/orca-mirrored-suites.mjs";
import { collectFunctionalEvidence, readFunctionalEvidence } from "./evidence.mjs";

const worktree = "src/main/git/worktrees/catalog/created-worktree-path-identity.test.ts";
const mirror = "src/shared/git/metadata/git-metadata-path.test.ts";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "orca-evidence-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const inventory = join(root, "apps/desktop/tests/desktop/orca-source-inventory.jsonl");
  const files = [
    worktree, mirror, "src/shared/file-access/cross-platform-path.test.ts",
    "src/main/acp/transport/acp-json-rpc-peer.test.ts",
    "src/main/daemon/transport/framing/testing/ndjson.test.ts",
  ];
  const rows = files.map((file, index) => ({ file, line: 33, title: "same title", id: "row" + index }));
  const index = rows.map(({ file, line, title }) => ({ file, cases: [{ line, name: title }] }));
  const summary = { source: sourceCommit, counts: { namedCases: rows.length } };
  await mkdir(dirname(inventory), { recursive: true });
  await writeFile(inventory, [summary, ...index].map(r => JSON.stringify(r)).join("\n"));
  const registry = new Map([...backendCasesBySource, ...mirroredCasesBySource({ summary, index })]);
  let sequence = 0;
  async function batch(statuses, modify = () => {}) {
    const directory = join(root, String(++sequence));
    await mkdir(directory);
    const evidence = join(directory, "suite-results.json");
    const reportPath = join(directory, "functional-report.json");
    const run = { source: sourceCommit, results: [] };
    const report = {
      source: sourceCommit,
      sourceDefinitions: rows.length,
      rows: rows.map(({ line, file, title: name }, i) => {
        const source = file + ":" + line;
        const variants = registry.get(source).map(({ id, migrated }, j) => {
          const status = statuses[i]?.[j] ?? "not-run";
          if (status === "not-run") return { id, migrated, status };
          const result = { id, status };
          if (id.startsWith("source-suite-")) result.checks = [{ title: "[" + id + "] " + name, status }];
          run.results.push(result);
          return { ...result, evidence, migrated };
        });
        return { source, name, variants };
      }),
    };
    modify(report, run);
    await writeFile(evidence, JSON.stringify(run));
    await writeFile(reportPath, JSON.stringify(report));
    return reportPath;
  }
  return { batch, read: (...paths) => collectFunctionalEvidence(rows, root, paths), rows };
}

test("an empty evidence selection does not run a reference checkout", async () => {
  assert.equal((await readFunctionalEvidence([], "", [], "")).size, 0);
});

test("aggregates variants, differentiates mirrors and ignores blocked or unrun declarations", async t => {
  const { read, batch } = await fixture(t);
  const path = await batch([["passed", "blocked"], ["passed"], ["blocked"]]);
  const result = await read(path, path);
  assert.equal(result.size, 2);
  assert.equal(result.get("row0").status, "partial");
  assert.match(result.get("row0").note, /1\/2/);
  assert.equal(result.get("row1").status, "passed");
  assert.match(result.get("row1").note, /镜像原测/);
  assert.equal(result.get("row1").source, "1/functional-report.json");
  assert.equal((await read(await batch([["passed"]]))).get("row0").status, "partial");
  assert.equal((await read(await batch([]))).size, 0);
});

test("complementary runs merge, and a conflicting failure wins in either order", async t => {
  const { batch, read } = await fixture(t);
  const a = await batch([["passed"]]);
  const b = await batch([["not-run", "passed"]]);
  const c = await batch([["failed"]]);
  assert.equal((await read(a, b)).get("row0").status, "passed");
  assert.equal((await read(a, b, c)).get("row0").status, "failed");
  assert.equal((await read(c, b, a)).get("row0").status, "failed");
});

test("rejects mismatched, missing, duplicated or unconfirmed results", async t => {
  const { read, batch, rows } = await fixture(t);
  for (const [modify, error] of [
    [r => { r.source = "old"; }, /report revision/],
    [(_, run) => { run.source = "old"; }, /results revision/],
    [r => r.rows.pop(), /Truncated/],
    [r => { r.rows[0].name = "other"; }, /Unknown declaration/],
    [r => { r.rows[1] = r.rows[0]; }, /Duplicate declaration/],
    [r => r.rows[0].variants.pop(), /Mismatched variants/],
    [(_, run) => run.results.push(run.results[0]), /Duplicate result/],
    [(_, run) => { run.results[0].status = "blocked"; }, /Unconfirmed/],
    [(_, run) => { run.results.at(-1).checks = []; }, /mirror status/],
    [(_, run) => { run.results[0].missing = "skipped"; }, /Incomplete variant/],
    [r => { r.rows[0].variants[0].evidence = "../unexpected"; }, /sibling/],
  ]) {
    await assert.rejects(read(await batch([["passed"], ["passed"]], modify)), error);
  }
  const path = await batch([["passed"]]);
  rows.push(rows[0]);
  await assert.rejects(read(path), /Ambiguous/);
});
