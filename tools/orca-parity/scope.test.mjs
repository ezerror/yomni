import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { classify, scopeReport, summarizeScope } from "./scope.mjs";
import { regressionFiles, verifyRegression, regressionEvidence, windowsArgvEvidence } from "./cli-regression.mjs";

test("Windows terminal evidence needs the actual pipe control and each distinct PTY probe", () => {
  const names = ["literals", "resume", "variadic", "value", "nested"].map(
    variant => "delivers literal arguments to a real Windows 'pty' child ('" + variant + "')",
  );
  const desktop = { tests: new Map([["tests/process-adapter-argv.test.ts", names]]) };
  assert.throws(() => windowsArgvEvidence(desktop));
  names.push("delivers literal arguments to a real Windows 'pipe' child ('literals')");
  assert.throws(() => windowsArgvEvidence(desktop));
  for (const variant of ["ps1", "function", "cmd"])
    names.push("delivers literal arguments to a real Windows 'pty' child ('" + variant + "')");
  assert.equal(windowsArgvEvidence(desktop).length, 9);
  names[1] = names[0];
  assert.throws(() => windowsArgvEvidence(desktop));
});

const pool = "src/main/codex/app-server/shared-servers/codex-shared-server-pool.test.ts";
const row = (file, decision, id = "sample", title = "") => {
  const entry = { file, id, decision, title };
  return { ...entry, scope: classify(entry) };
};

test("provider behavior can override a pool case without including Orca's own CLI or mobile UI", () => {
  assert.equal(row(pool, "原断言通过").scope.category, "行为参考");
  assert.equal(row(pool, "待核验", "2f9ee4c56e22dc12").scope.axis, "组合回归");
  assert.equal(row("src/cli/arguments/args.test.ts").scope.category, "无需纳入");
  assert.equal(row("mobile/src/agent-history/agent-history-resume-target.test.ts").scope.category, "行为参考");
  assert.equal(row("mobile/src/other.test.ts").scope.category, "无需纳入");
  assert.equal(row("future.test.ts").scope.category, "待判断");
  assert.throws(() => scopeReport([]), /Stale scope/);
});

test("only complete evidence counts and unresolved stop cases precede ordinary candidates", () => {
  const vendor = "src/main/acp/requests/acp-form-elicitation.test.ts";
  const native = "src/main/codex/history/resume/codex-session-resume-home.test.ts";
  const { summary, queue } = summarizeScope([
    row(pool, "原断言通过"), row(vendor, "原断言通过"), row(native, "行为用例通过"),
    row(native, "候选实现待核验", "candidate"), row(vendor, "本批失败", "failure"),
    row(pool, "部分验证", "2f9ee4c56e22dc12", "Stop during start"),
  ]);
  assert.deepEqual(summary.required, { total: 5, passed: 2, partial: 1, different: 1, unverified: 1 });
  assert.equal(queue.length, 3);
  assert.equal(queue[0].scope.axis, "组合回归");
  assert.equal(summary.axes["原生恢复"].passed, 1);
});

test("a green Vitest summary alone cannot award any CLI mappings", () => {
  const report = {
    success: true, numPassedTests: regressionFiles.length, numTotalTests: regressionFiles.length,
    testResults: regressionFiles.map(file => ({ status: "passed", name: resolve(file),
      assertionResults: [{ status: "passed", fullName: "another case" }] })),
  };
  const regression = verifyRegression(report, ".");
  assert.throws(() => regressionEvidence(regression, { rows: [{ id: "2ad085fc6760dcfa" }] }), /codex-inspection/);
  regression.tests.set("tests/codex-inspection.test.ts", ["classifies chatgpt login token_revoked"]);
  const catalog = { rows: [{ id: "2ad085fc6760dcfa" }, { id: "4b150016f0c3467d" }] };
  assert.throws(() => regressionEvidence(regression, catalog), /conversation-workflow\/tests\/workflow/);
  report.testResults[0].assertionResults[0].status = "pending";
  assert.throws(() => verifyRegression(report, "."), /another case/);
  assert.throws(() => verifyRegression({ ...report, testResults: report.testResults.slice(1) }, "."));
});
