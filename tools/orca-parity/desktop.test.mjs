import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  checkRecovery, checkTerminal, desktopGroup, desktopJobs, runDesktopChecks, readDesktopReport, recoveryCases, terminalCases,
} from "./desktop.mjs";

test("terminal checks compare process identities across fresh desktop launches", () => {
  assert.equal(new Set(terminalCases).size, 24);
  const report = { scenario: "split", passed: true, desktopPids: [4, 7], shellPids: [1, 2, 1, 2] };
  checkTerminal("split", report);
  for (const invalid of [
    { passed: false }, { scenario: "normal" }, { desktopPids: [7, 7] },
    { desktopPids: [4] }, { shellPids: [] }, { shellPids: [1, 2, 2, 1] },
    { shellPids: [1, 1, 1, 1] }, { shellPids: [1, 2, 1, 3] },
  ]) assert.throws(() => checkTerminal("split", { ...report, ...invalid }));
  const other = (scenario, shellPids) => checkTerminal(scenario, { ...report, scenario, shellPids });
  other("restart", [1, 1, 3]);
  other("normal", [1]);
  const probes = Array.from({ length: 17 }, (_, i) => i % 2 === 0 ? 11 : i + 11);
  other("split-loop", probes);
  assert.throws(() => other("split-loop", probes.slice(0, 9)));
  assert.throws(() => other("split-loop", probes.with(12, 99)));
  other("split-right", [1, 2, 2]);
  assert.throws(() => other("restart", [1, 1, 1]));
  assert.throws(() => other("normal", [1, 1]));
  assert.throws(() => other("split-right", [1, 2, 1]));
  assert.throws(() => other("basic", [1, 2]));
  assert.throws(() => other("unknown", [1, 1]));
});

test("a continuation, a dismissed offer and an edit are not interchangeable", () => {
  const steps = ["anchor", "interrupt", "continued", "terminal", "reopened"];
  const report = {
    phase: "passed", resumeCheck: true, dismissCheck: false, first: false,
    interrupted: true, refused: [], notes: [], handoffFailures: [],
    terminalReadyMs: 100, terminalStages: ["terminal.view.visible"],
    deliveries: steps.map((stage, i) => ({ stage, history: steps.slice(0, i + 1) })),
  };
  checkRecovery("resume", report);
  for (const bad of [
    { phase: "preparing" }, { notes: ["error"] }, { refused: ["wrong session"] },
    { resumeCheck: false }, { dismissCheck: true }, { interrupted: false },
    { deliveries: report.deliveries.slice(1) }, { terminalStages: [] },
    { deliveries: report.deliveries.map(row => ({ ...row, history: [] })) },
  ]) assert.throws(() => checkRecovery("resume", { ...report, ...bad }));
  assert.throws(() => checkRecovery("hide", report));
  assert.throws(() => checkRecovery("catalog", { passed: true }));
  const catalog = { passed: true, projection: true, saved: true, repaired: true,
    diagnostic: true, interactions: true, errors: [] };
  assert.throws(() => checkRecovery("catalog", catalog));
  checkRecovery("catalog", { ...catalog, policy: true });
  const changed = ["anchor", "interrupt", "edited", "terminal", "reopened"];
  const uncertain = {
    ...report, resumeCheck: false, dismissCheck: true, lostResume: true,
    deliveries: changed.map((stage, i) => ({ stage, history: changed.slice(0, i + 1)
      .filter(s => stage === "interrupt" || s !== "interrupt") })),
  };
  checkRecovery("uncertain", uncertain);
  assert.throws(() => checkRecovery("hide", uncertain));
  assert.throws(() => checkRecovery("uncertain", { ...uncertain, lostResume: false }));
  const handoff = {
    ...uncertain, dismissCheck: false, lostResume: false, zhHandoff: true,
    handoffFailures: [
      "TERMINAL_HISTORY", "TERMINAL_PENDING", "TERMINAL_UNSYNCED", "TERMINAL_CONNECTION",
      "TERMINAL_WORKSPACE", "TERMINAL_UNLINKED", "TERMINAL_REASONING", "TERMINAL_LISTEN",
      "TERMINAL_CONNECT", "TERMINAL_INITIALIZE",
    ],
  };
  checkRecovery("handoff-zh", handoff);
  for (const code of handoff.handoffFailures) {
    const incomplete = handoff.handoffFailures.filter(item => item !== code);
    assert.throws(() => checkRecovery("handoff-zh", { ...handoff, handoffFailures: incomplete }));
  }
  assert.equal(Object.keys(recoveryCases).length, 12);
});

test("ACP image checks require one upload, one prompt, persisted references and final cleanup", () => {
  const report = { passed: true, uploads: 1, prompts: 1, journal: true, reopened: true, removed: true, errors: [] };
  checkRecovery("images", report);
  for (const bad of [{ uploads: 2 }, { prompts: 2 }, { journal: false }, { reopened: false }, { removed: false }, { errors: ["load failed"] }])
    assert.throws(() => checkRecovery("images", { ...report, ...bad }));
  const job = desktopJobs("recovery").find(entry => entry.name === "recovery-images");
  assert.equal(job.args[0], "apps/desktop/tests/desktop/acp-tool-images.e2e.mjs");
  assert.equal(job.prefix, "acp-tool-images-");
});

test("history checks require live append, image diagnostics and closing deleted panes", () => {
  const result = { passed: true, count: 20, openCodeLive: 2503, imageHistory: true, imageDiagnostics: true, deletedPanes: true, worktree: true, copy: true, child: true, locale: "zh-CN" };
  checkRecovery("history", result);
  for (const bad of [{ openCodeLive: 2501 }, { openCodeLive: 2502 }, { imageHistory: false }, { imageDiagnostics: false }, { deletedPanes: false }, { worktree: false }, { copy: false }, { child: false }])
    assert.throws(() => checkRecovery("history", { ...result, ...bad }));
});

test("batch evidence must come from the same fresh profile and match its saved report", async t => {
  const out = await mkdtemp(join(tmpdir(), "yomni-batch-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  const folder = await mkdtemp(join(out, "codex-edit-"));
  const file = join(out, "case.log");
  const data = JSON.stringify({ phase: "passed" });
  await writeFile(file, folder + "\n" + data + "\n");
  await assert.rejects(readDesktopReport(out, "case", "codex-edit-"));
  await writeFile(join(folder, "report.json"), data);
  const check = () => readDesktopReport(out, "case", "codex-edit-");
  assert.equal((await check()).report.phase, "passed");
  await writeFile(file, folder + "\n{}\n");
  await assert.rejects(check());
  await writeFile(file, join(out, "..", "codex-edit-foreign") + "\n" + data);
  await assert.rejects(check(), /Missing isolated output/);
});

test("batch profiles stay independent and diagnostics survive a failed sibling", async () => {
  const seen = new Set();
  let active = 0;
  let peak = 0;
  await assert.rejects(desktopGroup(["a", "b", "c", "d"], async name => {
    assert(!seen.has(name));
    seen.add(name);
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    if (name === "b") throw new Error("failed profile b");
    return name;
  }), /failed profile b/);
  assert.equal(active, 0);
  assert.equal(peak, 2);
  assert.deepEqual([...seen], ["a", "b", "c", "d"]);
});

test("the complete desktop batch drains all three suites after failures and withholds promotions", async t => {
  const out = await mkdtemp(join(tmpdir(), "yomni-drain-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  const entries = desktopJobs("desktop");
  assert.equal(entries.length, 49);
  const seen = new Set();
  await assert.rejects(runDesktopChecks("desktop", out, async (name, args) => {
    assert(!seen.has(name));
    seen.add(name);
    assert(args[0].startsWith("apps/desktop/tests/desktop/"));
    if (name !== "recovery-history") throw new Error("incomplete " + name);
    const dir = await mkdtemp(join(out, "agent-history-"));
    const data = JSON.stringify({ passed: true, count: 20, openCodeLive: 2503, imageHistory: true, imageDiagnostics: true, deletedPanes: true, worktree: true, copy: true, child: true, locale: "zh-CN" });
    await writeFile(join(out, name + ".log"), dir + "\n" + data);
    await writeFile(join(dir, "report.json"), data);
  }), error => error instanceof AggregateError && error.errors.length === entries.length - 1);
  assert.deepEqual([...seen].sort(), entries.map(entry => entry.name).sort());
  const report = JSON.parse(await readFile(join(out, "desktop-failed.json")));
  assert.deepEqual(report.filter(r => r.passed).map(r => r.name), ["recovery-history"]);
  for (const suite of ["recovery", "terminal", "delivery"]) {
    assert.deepEqual(report.filter(row => row.name.startsWith(suite + "-")).map(row => row.name),
      desktopJobs(suite).map(row => row.name));
  }
});
