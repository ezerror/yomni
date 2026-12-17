import assert from "node:assert/strict";
import test from "node:test";
import { bindImports, csvLine, exportsOf, importsOf, readRows, syntax } from "./catalog.mjs";
import { buildReport, protocolEvidence, updatedCsv } from "./report.mjs";
import { resolve } from "node:path";

const header = ["模块初分", "证据状态", "追踪编号", "测试组", "行为或条件（原题）", "Orca 测试路径",
  "行号", "参数化或条件", "直接断言调用数（估算）", "已核对的 Yomni 实现", "证据边界", "源码片段 SHA-256"];
const file = "src/main/git/repositories/cloning/saved-clone-target.test.ts";
const fields = ["Git", "待核验", "first", "load", 'keeps "a,b" intact', file, 8, "", 2, "", "", "1".repeat(64)];
function fixture(...more) {
  const source = "\uFEFF" + [header, fields, ...more].map(csvLine).join("\r\n") + "\r\n";
  const rows = readRows(source);
  return { rows, source, suites: [{ file, cases: rows, hash: "abc", imports: [] }] };
}

test("preserves quoted commas, BOM and unrelated evidence on a round trip", () => {
  const catalog = fixture();
  assert.equal(catalog.rows[0].title, fields[4]);
  assert.equal(updatedCsv(catalog, new Map()), catalog.source);
  assert.throws(() => fixture(fields), /Duplicate/);
  assert.throws(() => readRows(catalog.source.replace(file, "../outside")), /source path/);
});

test("resolves aliased imports while excluding types, side effects and ambiguous implementations", () => {
  const inspect = source => syntax("case.ts", source);
  const imports = importsOf(inspect('import { type Foo, run as start } from "./local"; import {it} from "vitest";'));
  const targets = [{ path: "src/run.ts", exports: exportsOf(inspect("export function run() {}")) }];
  assert.deepEqual(bindImports(imports, targets), { "./local": "src/run.ts" });
  assert.equal(bindImports(imports, [...targets, ...targets]), undefined);
  assert.equal(bindImports(importsOf(inspect('import "./setup"')), targets), undefined);
  assert.equal(bindImports(importsOf(inspect('import * as items from "./local"')), targets), undefined);
  assert.equal(bindImports(importsOf(inspect('import {run} from "dependency"')), targets), undefined);
});

test("a candidate never changes coverage, partial evidence never becomes a pass", () => {
  const catalog = fixture();
  const hits = new Map([["first", [{ path: "likely.ts", score: 99 }]]]);
  const run = (evidence = new Map()) => buildReport(catalog, hits, [], evidence, new Map());
  assert.equal(run().proposals.size, 0);
  assert.equal(run().backlog[0].remaining, 1);
  const partial = run(new Map([["first", { status: "partial", note: "one case" }]]));
  assert.equal(readRows(updatedCsv(catalog, partial.proposals))[0].status, "部分验证");
  assert.equal(run(new Map([["first", { status: "failed" }]])).proposals.size, 0);
  catalog.rows[0].status = "存在差异";
  assert.equal(run(new Map([["first", { status: "passed" }]])).proposals.size, 0);
});

test("maps only unique exact dual results and rejects stale or incomplete input", () => {
  const catalog = fixture();
  const target = resolve("plugins/model-cli/src/demo.ts");
  const report = { inputs: [{ test: file, sha256: "abc" }], cases: [file + "::load " + fields[4]],
    matched: 1, bindings: [{ test: file, targets: [target] }] };
  const check = (r = report) => protocolEvidence(catalog, r, process.cwd());
  assert.equal(check().size, 1);
  assert.throws(() => check({ ...report, matched: 2 }), /Incomplete/);
  assert.throws(() => check({ ...report, inputs: [{ test: file, sha256: "other" }] }), /changed/);
  assert.equal(check({ ...report, cases: [file + "::other " + fields[4]] }).size, 0);
  for (const flags of ["each", "conditional", "skipIf"]) {
    catalog.rows[0].flags = flags;
    assert.equal(check().size, 0);
  }
  catalog.rows[0].flags = "";
  catalog.rows.push({ ...catalog.rows[0], id: "second" });
  assert.equal(check().size, 0);
});

test("a generic process export alone cannot put an unrelated plugin into the migration queue", () => {
  const catalog = fixture();
  catalog.suites[0].imports = importsOf(syntax("suite.ts", 'import {runProcess} from "./run-process"'));
  const targets = [{ path: "plugins/voice-input/src/backend.ts", exports: new Set(["runProcess"]) }];
  const result = buildReport(catalog, new Map(), targets, new Map(), new Map());
  assert.equal(result.summary.exactExportFiles, 1);
  assert.equal(result.summary.suggestedFiles, 0);
  assert.equal(result.backlog[0].bindings, undefined);
  assert.equal(result.proposals.size, 0);
});

test("credits a reviewed parameterized declaration only with every distinct execution on its bound implementation", () => {
  const path = "src/main/codex/structured/threads/codex-reported-permission-mode.test.ts";
  const hash = "6c29ed4a457a91edca7eed9bf067b25cbee4a77e6e37cf13ca598da2b50fdafa";
  const group = "reportedCodexPermissionMode";
  const title = "names no mode for a writable workspace that asks on request: %o";
  const row = { id: "983396d430bb9590", group, title, flags: "each" };
  const target = resolve("plugins/model-cli/src/protocols/codex-reported-policy.ts");
  const cases = ["'workspace-write'", "{ type: 'workspaceWrite', writableRoots: [ '/configured' ] }"]
    .map(value => path + "::" + group + " " + title.replace("%o", value));
  function check(names, binding = target, sha256 = hash) {
    return protocolEvidence({ suites: [{ file: path, hash: sha256, cases: [row] }] }, {
      inputs: [{ test: path, sha256 }], matched: names.length, cases: names,
      bindings: [{ test: path, targets: [binding] }],
    }, process.cwd());
  }
  assert.equal(check(cases).get(row.id)?.implementation, "plugins/model-cli/src/protocols/codex-reported-policy.ts");
  assert.equal(check(cases.slice(0, 1)).size, 0);
  assert.equal(check([cases[0], cases[0]]).size, 0);
  assert.equal(check([...cases, cases[1]]).size, 0);
  assert.equal(check(cases, resolve("plugins/model-cli/src/unrelated.ts")).size, 0);
  assert.equal(check(cases, target, "different").size, 0);
  row.flags = "conditional";
  assert.equal(check(cases).size, 0);
});
