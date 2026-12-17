import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { deliveryArgs, deliveryCases, verifyDelivery } from "./delivery.mjs";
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
  images: [],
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
  if (name === "images") {
    assert.deepEqual(report, {
      passed: true, uploads: 1, prompts: 1, journal: true, reopened: true, removed: true, errors: [],
    });
    return;
  }
  if (name === "history") {
    assert.deepEqual(report, {
      passed: true, count: 20, openCodeLive: 2503, imageHistory: true, imageDiagnostics: true, deletedPanes: true, worktree: true, copy: true, child: true, locale: "zh-CN",
    });
    return;
  }
  if (name === "catalog") {
    assert.deepEqual(report, {
      passed: true, projection: true, saved: true, repaired: true,
      diagnostic: true, policy: true, interactions: true, errors: [],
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
      "TERMINAL_REASONING", "TERMINAL_LISTEN", "TERMINAL_CONNECT", "TERMINAL_INITIALIZE",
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

const recoveryScripts = {
  history: ["agent-history-pages.e2e.mjs", "agent-history-"],
  catalog: ["cli-catalog-recovery.e2e.mjs", "cli-catalog-recovery-"],
  images: ["acp-tool-images.e2e.mjs", "acp-tool-images-"],
};

export function desktopJobs(mode) {
  const jobs = [];
  if (mode === "recovery" || mode === "desktop") {
    for (const [id, flags] of Object.entries(recoveryCases)) {
      const [script, prefix] = recoveryScripts[id] ?? ["codex-edit-handoff.e2e.mjs", "codex-edit-"];
      jobs.push({ name: "recovery-" + id, args: [desktop + script, ...flags], prefix,
        check: report => checkRecovery(id, report) });
    }
  }
  if (mode === "terminal" || mode === "desktop") {
    for (const id of terminalCases) {
      jobs.push({ name: "terminal-" + id, args: [desktop + "terminal-reconnect.e2e.mjs", id],
        prefix: "terminal-reconnect-", file: "results.json", check: report => checkTerminal(id, report) });
    }
  }
  if (mode === "delivery" || mode === "desktop") {
    for (const test of deliveryCases) {
      jobs.push({ name: "delivery-" + test.id, args: deliveryArgs(test),
        prefix: "codex-edit-", check: report => verifyDelivery(test, report) });
    }
  }
  assert(jobs.length && new Set(jobs.map(job => job.name)).size === jobs.length);
  return jobs;
}

export async function runDesktopChecks(mode, out, launch) {
  const passed = new Map();
  const jobs = desktopJobs(mode);
  try {
    return await desktopGroup(jobs, async ({ name, args, prefix, file, check }) => {
      await launch(name, args);
      const entry = await readDesktopReport(out, name, prefix, file);
      check(entry.report);
      passed.set(name, entry);
      return entry;
    });
  } catch (error) {
    // Keep per-case evidence for diagnosis. Never feed a partial run into
    // the mapping and promotion stage, even when called with --apply.
    const progress = jobs.map(({ name }) => ({
      name, passed: passed.has(name), log: name + ".log", folder: passed.get(name)?.folder,
    }));
    await writeFile(join(out, "desktop-failed.json"), JSON.stringify(progress, null, 2) + "\n");
    throw error;
  }
}
