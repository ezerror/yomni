import assert from "node:assert/strict";
import { test } from "node:test";
import { csvLine } from "./catalog.mjs";
import { buildReport, updatedCsv } from "./report.mjs";

const original = [
  "模型与会话",
  "部分验证",
  "5b5ada9e0e2a7b2e",
  "readOpenCodeTranscriptPage",
  "preserves ordinary text beside an oversized UTF-8 attachment part",
  "src/main/native-chat/transcript-history/opencode/transcript-opencode-sqlite-query.test.ts",
  "86",
  "",
  "3",
  "plugins/model-cli/src/opencode-history.ts",
  "T76 同库保留大附件旁的原文。未实现独立省略提示。",
  "038efc4e02afbe1e5857222459b108129d9ea61ff3e80cf59d8b693c9897c9e4"
];
const success = { implementation: "plugins/model-cli/src/opencode-transcript.ts",
  status: "passed", note: "page and omission checked", source: "protocol" };

function fixture(patch = {}, direct = success, plugin, functional) {
  const fields = original.slice();
  for (const [i, value] of Object.entries(patch)) fields[i] = value;
  const [module, status, id, group, title, file, line, flags, , implementation, note, hash] = fields;
  const row = { fields, module, status, id, group, title, file, line, flags, implementation, note, hash };
  const catalog = { source: "header\r\n" + csvLine(fields) + "\r\n", rows: [row],
    suites: [{ file, cases: [row], imports: [] }] };
  const report = buildReport(catalog, new Map(), [], functional ? new Map([[id, functional]]) : new Map(), new Map([[id, direct]]),
    plugin ? new Map([[id, plugin]]) : new Map());
  return { catalog, ...report };
}

test("the ACP image row requires the full desktop recovery report for its exact previous evidence", () => {
  const prior = [
    "模型与会话", "部分验证", "dbef1a5c84dad551", "",
    "keeps a pathless tool image once, by reference, through journal, wire, preview and sweep",
    "src/main/acp/timeline/acp-tool-images.test.ts", "59", "", "6",
    "plugins/model-cli/src/protocols/acp-tool-images.ts",
    "去重和结果保存已测，文件引用生命周期未对齐",
    "2af44f34f44bc0f11c7e78f5ed6b68a460a047c0900de559708ce0ad7888b3f1",
  ];
  const evidence = { status: "passed", source: "recovery", note: "reopened and removed",
    implementation: "plugins/runs/src/cli-tool-images.ts" };
  const { catalog, proposals } = fixture(prior, null, evidence);
  assert.equal(proposals.get(prior[2]).status, "行为用例通过");
  const text = updatedCsv(catalog, proposals);
  assert(text.includes(prior[10]) && text.includes(evidence.note));
  for (const change of [{ source: "plugin" }, { status: "partial" }, { status: "failed" }])
    assert.equal(fixture(prior, null, { ...evidence, ...change }).proposals.size, 0);
  assert.equal(fixture({ ...prior, 10: "changed" }, null, evidence).proposals.size, 0);
});

test("a dedicated session check can complete an older request-only observation but never hide a failure", () => {
  const review = [
    "模型与会话", "部分验证", "a3bf317d8f00d37b", "runCodexHookTrustGrantSession",
    "kills a hung server at the session deadline", "src/main/codex/app-server/codex-app-server-client.test.ts",
    "254", "concurrent", "2", "plugins/model-cli/src/adapters/codex-terminal-server.ts",
    "T218–T220。挂起请求到期后显式关闭，终端初始化取消确认进程退出。未复用原仓 hooks 授信流程。",
    "ed3ed3a00225644ede49527dad270e230b1885a16fdcec3ae4aafa37e318a729",
  ];
  const run = status => fixture(review, null, { ...success, source: "plugin", note: "session reaped" },
    { status, source: "functional", note: "request timeout" });
  const { proposals, catalog } = run("partial");
  assert.equal(proposals.get(review[2]).status, "行为用例通过");
  assert(updatedCsv(catalog, proposals).includes("session reaped"));
  assert.equal(run("failed").proposals.size, 0);
});

test("a reviewed exact protocol rerun supersedes one partial result and preserves the earlier evidence", () => {
  const { catalog, rows, proposals, summary } = fixture();
  assert.equal(rows[0].decision, "原断言通过");
  assert.equal(rows[0].implementation, success.implementation);
  assert.equal(summary.upgraded, 1);
  assert.equal(summary.added, 0);
  const csv = updatedCsv(catalog, proposals);
  assert(csv.includes(original[10]) && csv.includes(success.note) && csv.endsWith("\r\n"));
  assert.equal(fixture({ 1: "原断言通过" }).proposals.size, 0);
  catalog.rows[0].fields[10] += " changed";
  assert.throws(() => updatedCsv(catalog, proposals));
});

test("a current failure, partial evidence, a changed row or an unreviewed mapping cannot promote a result", () => {
  for (const next of [
    fixture({ 1: "存在差异" }), fixture({ 2: "other" }), fixture({ 10: "new warning" }),
    fixture({ 11: "changed" }), fixture({}, { ...success, source: "plugin" }),
    fixture({}, { ...success, status: "partial" }), fixture({}, success, { status: "failed" }),
  ]) {
    assert.equal(next.proposals.size, 0);
    assert.equal(updatedCsv(next.catalog, next.proposals), next.catalog.source);
  }
  assert.equal(fixture({}, success, { status: "failed" }).rows[0].decision, "本批失败");
});

test("unreviewed rows still receive original and partial evidence on the ordinary path", () => {
  const clean = { 1: "待核验", 2: "new", 9: "", 10: "" };
  const run = fixture(clean);
  assert.equal(run.summary.added, 1);
  assert.equal(run.summary.upgraded, 0);
  assert(updatedCsv(run.catalog, run.proposals).includes(success.note));
  const partial = fixture(clean, null, { ...success, status: "partial", source: "plugin" });
  assert.equal(partial.rows[0].decision, "部分验证");
});
