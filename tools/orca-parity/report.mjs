import assert from "node:assert/strict";
import { relative } from "node:path";
import { bindImports, csvLine } from "./catalog.mjs";

const implementations = new Map([
  ["exec-file-capture-bytes", "packages/plugin-sdk/src/workspace-process.ts"],
  ["saved-clone-target", "plugins/projects/src/project-clones.ts"],
  ["worktree-diff-stamp", "plugins/git/src/run-changes.ts"],
  ["created-worktree-path-identity", "plugins/worktrees/src/worktrees.ts"],
  ["worktree-symlink-detection", "plugins/worktrees/src/worktrees.ts"],
  ["git-dir-branch-state", "plugins/worktrees/src/worktrees.ts"],
  ["worktree-removal-real-git", "plugins/worktrees/src/worktrees.ts"],
  ["worktree-logic", "plugins/worktrees/src/worktrees.ts"],
  ["worktree-removal-safety", "plugins/worktrees/src/worktrees.ts"],
  ["terminal-bracketed-paste", "plugins/terminal/ui/terminal-paste.ts"],
  ["edge-wrapped-terminal-http-links", "plugins/terminal/ui/terminal-links.ts"],
  ["cross-platform-path", "plugins/worktrees/src/git-paths.ts"],
  ["git-remote-error", "plugins/project-actions/src/git.ts"],
  ["git-status-porcelain-parser", "plugins/file-manager/src/git-status.ts"],
]);

export function protocolEvidence(catalog, report, repoRoot) {
  const evidence = new Map();
  if (!report) return evidence;
  assert(report.matched && report.matched === report.cases.length, "Incomplete protocol run");
  const cases = new Set(report.cases);
  const byPath = new Map(catalog.suites.map(s => [s.file, s]));
  for (const input of report.inputs) {
    const suite = byPath.get(input.test);
    assert(suite?.hash === input.sha256, "Test changed: " + input.test);
    const target = report.bindings.find(b => b.test === input.test)?.targets[0];
    assert(target, "Missing target: " + input.test);
    const implementation = relative(repoRoot, target).replaceAll("\\", "/");
    assert(implementation.startsWith("plugins/model-cli/"), "Unexpected binding: " + target);
    const key = row => input.test + "::" + [row.group.replaceAll(" > ", " "), row.title].filter(Boolean).join(" ");
    const byName = Map.groupBy(suite.cases, key);
    for (const row of suite.cases) {
      // Dynamic titles, conditional cases and repeated names need their own
      // expansion evidence. Never credit the containing file indiscriminately.
      if (row.unmatched || row.flags || byName.get(key(row)).length !== 1 || !cases.has(key(row))) continue;
      evidence.set(row.id, { status: "passed", implementation, source: "protocol",
        note: "同版本原测两端通过，已核对导入路径及完整测试名" });
    }
  }
  return evidence;
}

const counts = items => Object.fromEntries([...Map.groupBy(items, value => value)].map(([k, v]) => [k, v.length]));
export function buildReport(catalog, candidates, targets, functional, protocol, plugin = new Map()) {
  const proposals = new Map();
  const queues = catalog.suites.map(suite => {
    const exact = bindImports(suite.imports, targets);
    // A generic function such as runProcess can have exactly one unrelated
    // export. Require independent retrieval evidence before proposing a file.
    const bindings = exact && Object.values(exact).every(path => suite.cases.some(row =>
      candidates.get(row.id)?.some(hit => hit.path === path))) ? exact : undefined;
    const entries = suite.cases.map(row => {
      const hits = candidates.get(row.id) ?? [];
      const local = plugin.get(row.id);
      const result = functional.get(row.id) ?? local;
      const direct = protocol.get(row.id);
      const evidence = [functional.get(row.id), local, direct].filter(Boolean);
      const failed = evidence.some(item => item.status === "failed");
      const reviewed = row.status !== "待核验";
      const implementation = direct?.implementation ?? result?.implementation ??
        implementations.get(row.file.split("/").at(-1).replace(/\.test\.ts$/, ""));
      // Previously recorded limitations or failures always survive a rerun.
      if (!reviewed && !failed && !row.unmatched && implementation && evidence.length) {
        const status = direct ? "原断言通过" : result.status === "passed" ? "行为用例通过" : "部分验证";
        proposals.set(row.id, { status, implementation, note: (direct ?? result).note });
      }
      const decision = failed ? "本批失败" : row.unmatched ? "源码待复核" :
        reviewed ? row.status : proposals.get(row.id)?.status ?? (evidence.length ? "执行结果待复核" :
          suite.native ? "原生入口待核验" : bindings ? "同名导出待双跑" :
          hits.length ? "候选实现待核验" : "未找到可靠候选");
      return { id: row.id, module: row.module, file: row.file, line: row.line, group: row.group, title: row.title,
        hash: row.hash, flags: row.flags, symbols: row.symbols, previous: row.status, decision, evidence,
        implementation: row.implementation || proposals.get(row.id)?.implementation, note: row.note, candidates: hits };
    });
    const unresolved = entries.filter(e => e.previous === "待核验" && !proposals.has(e.id));
    return { file: suite.file, module: entries[0].module, bindings, exact, native: suite.native,
      count: entries.length, remaining: unresolved.length,
      withCandidate: unresolved.filter(e => e.candidates.length).length, entries };
  });
  const rows = queues.flatMap(q => q.entries);
  const summarize = list => ({
    total: list.length, prior: list.filter(r => r.previous !== "待核验").length,
    added: list.filter(r => proposals.has(r.id)).length, decisions: counts(list.map(r => r.decision)),
  });
  const modules = Object.fromEntries([...Map.groupBy(rows, r => r.module)].map(([k, list]) => [k, summarize(list)]));
  const summary = { ...summarize(rows), modules, newEvidence: counts([...proposals.values()].map(p => p.status)),
    files: queues.length, exactExportFiles: queues.filter(q => q.exact).length,
    suggestedFiles: queues.filter(q => q.bindings).length,
    sourceMismatch: rows.filter(r => r.decision === "源码待复核").length,
    withCandidates: rows.filter(r => r.candidates.length).length };
  const backlog = queues.filter(q => q.remaining).sort((a,b) => Number(!!b.bindings) - Number(!!a.bindings) ||
    b.withCandidate - a.withCandidate || b.remaining - a.remaining || a.file.localeCompare(b.file));
  return { rows, summary, proposals, backlog };
}

export function updatedCsv(catalog, proposals) {
  const lines = catalog.source.split(/\r?\n/);
  for (const [i, row] of catalog.rows.entries()) {
    const change = proposals.get(row.id);
    if (!change) continue;
    assert.equal(row.status, "待核验");
    const fields = row.fields.slice();
    assert(!fields[9] && !fields[10] && !row.unmatched);
    fields[1] = change.status;
    fields[9] = change.implementation;
    fields[10] = change.note;
    lines[i + 1] = csvLine(fields);
  }
  return lines.join(catalog.source.includes("\r\n") ? "\r\n" : "\n");
}
