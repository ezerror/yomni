import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { splitIterations, terminalCases } from "../../apps/desktop/tests/desktop/terminal-reconnect-cases.mjs";

export { terminalCases };
const desktop = "apps/desktop/tests/desktop/";
const startup = "--check-terminal-startup";
export const recoveryCases = {
  hide: ["--dismiss-resume", startup],
  uncertain: ["--lost-resume", startup],
  resume: ["--resume-receipt", startup],
  catalog: [],
  history: [],
  "handoff-zh": ["--zh-handoff", startup],
  handoff: ["--handoff-checks", startup, "--reopen-before-edit", "--keep-draft"],
  "first-state": ["--busy-state", "--first", "--reopen-before-edit"],
  held: ["--zh-store"],
  bars: ["--check-action-bars", startup],
  pinned: ["--pinned-edit", "--pinned-restart", "--busy-store"],
};

// Each invocation owns a different data root. Collect every failure but
// withhold evidence until the entire group has finished successfully.
export async function desktopGroup(names, run) {
  const pending = [...names];
  const failures = [];
  const reports = new Map();
  async function worker() {
    while (pending.length) {
      const name = pending.shift();
      try { reports.set(name, await run(name)); }
      catch (error) { failures.push(error); }
    }
  }
  await Promise.all([worker(), worker()]);
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, "Desktop checks failed");
  return names.map(name => reports.get(name));
}

function pids(values) {
  assert(Array.isArray(values) && values.length);
  assert(values.every(pid => Number.isSafeInteger(pid) && pid > 0));
}
export function checkTerminal(name, report) {
  assert(terminalCases.includes(name));
  assert.equal(report.scenario, name);
  assert.equal(report.passed, true);
  const { desktopPids, shellPids } = report;
  pids(desktopPids);
  pids(shellPids);
  assert.equal(desktopPids.length, name === "cycles" ? 4 : 2);
  assert.equal(new Set(desktopPids).size, desktopPids.length);
  const [original, right] = shellPids;
  if (name.startsWith("split")) {
    assert.notEqual(original, right);
    if (name === "split-loop") {
      assert.equal(shellPids.length, 1 + 2 * splitIterations);
      shellPids.forEach((pid, i) => assert.equal(pid === original, i % 2 === 0));
    } else {
      const kept = name === "split" ? [original, right]
        : name === "split-right" || name === "split-unicode" ? [right] : [original];
      assert.deepEqual(shellPids, [original, right, ...kept]);
    }
  } else if (name === "restart") {
    assert.equal(shellPids.length, 3);
    assert.equal(shellPids[1], original);
    assert.notEqual(shellPids[2], original);
  } else {
    const ended = ["close", "delete", "logout-unopened", "normal", "normal-crash", "offline-exit"];
    const count = ended.includes(name) ? 1 : name === "cycles" ? 4 :
      ["hidden", "reload"].includes(name) ? 3 : 2;
    assert.deepEqual(shellPids, Array(count).fill(original));
  }
}

export function checkRecovery(name, report) {
  if (name === "history") {
    assert.deepEqual(report, {
      passed: true, count: 20, openCodeLive: 2503, copy: true, child: true, locale: "zh-CN",
    });
    return;
  }
  if (name === "catalog") {
    assert.deepEqual(report, {
      passed: true, projection: true, saved: true, repaired: true,
      diagnostic: true, interactions: true, errors: [],
    });
    return;
  }
  const flags = recoveryCases[name];
  assert(flags);
  assert.equal(report.phase, "passed");
  assert.equal(report.interrupted, true);
  assert.deepEqual(report.refused, []);
  assert.deepEqual(report.notes, []);
  assert.equal(report.first, name === "first-state");
  assert.equal(report.dismissCheck, name === "hide" || name === "uncertain");
  assert.equal(report.lostResume ?? false, name === "uncertain");
  assert.equal(report.resumeCheck, name === "resume");
  if (flags.includes(startup)) {
    assert(Number.isFinite(report.terminalReadyMs) && report.terminalReadyMs >= 0);
    assert(report.terminalStages.includes("terminal.view.visible"));
  }
  if (name.startsWith("handoff")) {
    assert.equal(report.zhHandoff, name === "handoff-zh");
    assert.deepEqual(report.handoffFailures, [
      "TERMINAL_HISTORY", "TERMINAL_PENDING", "TERMINAL_UNSYNCED",
      "TERMINAL_CONNECTION", "TERMINAL_WORKSPACE", "TERMINAL_UNLINKED",
    ]);
    if (!report.zhHandoff) assert(report.keepDraft && report.reopenBeforeEdit);
  } else assert.deepEqual(report.handoffFailures, []);
  if (name === "bars") assert(report.checkBars && report.busy);
  if (name === "held") assert(report.heldStore && report.zhStore);
  if (name === "first-state") assert(report.busyState && report.reopenBeforeEdit);
  if (name === "pinned") assert(report.pinnedEdit && report.pinnedRestart && report.busyStore);
  const stages = [...(report.first ? [] : ["anchor"]), "interrupt",
    report.resumeCheck ? "continued" : "edited", "terminal", "reopened"];
  assert.deepEqual(report.deliveries.map(row => row.stage), stages);
  for (const [i, row] of report.deliveries.entries()) {
    assert.deepEqual(row.history, stages.slice(0, i + 1).filter(stage =>
      report.resumeCheck || stage !== "interrupt" || row.stage === stage));
  }
}

// A row in the log is not sufficient on its own. Also read the report saved
// under this invocation's fresh artifact directory.
export async function readDesktopReport(out, name, prefix, file = "report.json") {
  const lines = (await readFile(join(out, name + ".log"), "utf8")).trim().split(/\r?\n/);
  const folder = lines[0].replace(/^Artifacts /, "");
  const child = relative(out, folder);
  assert(child.startsWith(prefix) && /^[a-zA-Z0-9]+$/.test(child.slice(prefix.length)),
    "Missing isolated output for " + name);
  const report = JSON.parse(lines.at(-1));
  assert.deepEqual(report, JSON.parse(await readFile(join(out, child, file), "utf8")));
  return { name, folder: child, report };
}

export async function runDesktopChecks(mode, out, launch) {
  const terminal = mode === "terminal";
  const names = terminal ? terminalCases : Object.keys(recoveryCases);
  return desktopGroup(names, async id => {
    const name = mode + "-" + id;
    const args = terminal ? ["terminal-reconnect.e2e.mjs", id] :
      id === "history" ? ["agent-history-pages.e2e.mjs"] :
      id === "catalog" ? ["cli-catalog-recovery.e2e.mjs"] :
      ["codex-edit-handoff.e2e.mjs", ...recoveryCases[id]];
    await launch(name, [desktop + args[0], ...args.slice(1)]);
    const entry = await readDesktopReport(out, name, terminal ? "terminal-reconnect-" :
      id === "history" ? "agent-history-" : id === "catalog" ? "cli-catalog-recovery-" : "codex-edit-", terminal ? "results.json" : "report.json");
    if (terminal) checkTerminal(id, entry.report);
    else checkRecovery(id, entry.report);
    return entry;
  });
}
