import assert from "node:assert/strict";
import { relative } from "node:path";
import { bindImports, csvLine, sha256 } from "./catalog.mjs";

// A partial finding stays partial by default. Supersede only a reviewed
// declaration with its exact prior evidence, after the named lane has passed.
const promotions = new Map([
  // The Windows PTY now exercises PowerShell scripts, functions, and cmd wrappers.
  ["a8d2238f7ff7edc7", ["plugin", "1a406d643a244a6af8c75a0068d4e157057a3671e7ca7e265033ed734113c27c"]],
  // The desktop now exercises the double click and subsequent send on the same session.
  ["501ceaf9ffe74c03", ["delivery", "18f4645a1c9dd7f68816d0330ecd86609dcef2b602492f6333658dd97b885660"]],
  // Stop while the draft's preparatory read is pending, then release the read.
  ["569ff7127e07f824", ["delivery", "66aba6641aea4f009799f3b707495961d3128d2fb3b6e00aa5a9385dbbbbe20f"]],
  // Missing Codex rollout releases its native thread for another conversation.
  ["0c60e9d440aa7b7e", ["plugin", "cf67666bfd961be7a052897954dd9a60dc25c0ad0b34aa743de69273fcff9082"]],
// Explicit Codex refresh joins or replaces a pending program lookup.
  ["60ed780a8c2f1ce9", ["plugin", "0ef3526bc92441d3eb23c34bb4e512577c329a2dceb8ed74881f76d212fd5a6c"]],
  ["121048ac387d83ad", ["plugin", "e4a15f45bdb0103af7c854c309628357425b13e431cd00155abc1ed7ee01aaad"]],
  ["249481418f20f161", ["plugin", "1ff2c142e5370f7a34dc0a82e18f8ec700b102c65020b9db0f17eee6ee798e2c"]],
  ["e1808f2ce764db26", ["plugin", "1e39b14105f779da923a98de2d3bd5fe8cfec7000d9d1493d97defdf4bea2ce7"]],

  // Transport behavior, including a dedicated app-server session deadline.
  ["c31c66566b58e0e4", ["plugin", "877265e9207d072d79f560660f98afe656c9aebc141cf4f97899214eb98d1476"]],
  ["a3bf317d8f00d37b", ["plugin", "dcedfe9e66fa8829fdc4e641d4e81871ac03be79de8360fd763fada11cbf76f8"]],
  // OpenCode SQLite pages, omissions and per-session activity.
  ["5b5ada9e0e2a7b2e", ["protocol", "5e57eb0a5be937336957da39c3bb4e76e48659614cdf4308729dfa425d421bdd"]],
  ["fad9b3cc2b98ef55", ["protocol", "905ece9be28492eff1302da03f2879b2706ecb157030e67b50872f3db8eedf00"]],
  ["c5af54381f00f18c", ["protocol", "995e896abafd135fd892260054e0987401da1cc0b9cd37b9bb84216c94c7da57"]],
  ["6515b815a373a450", ["protocol", "4cfc6c32c9bf5ce3116a4038f40023738aaff808e39603169220ef4372d16d75"]],
  ["e2f31a28f6095ce6", ["protocol", "565c0eb80ef6431d5fec38be63712555169a6396de0f58da919cd05d739c4fd2"]],
]);

function approvedUpgrade(row, evidence) {
  if (row.status !== "部分验证" || row.unmatched || !row.fields || evidence?.status !== "passed") return false;
  const approval = promotions.get(row.id);
  return approval && approval[0] === evidence.source && approval[1] === sha256(JSON.stringify(row.fields));
}

// These adapters only translate the test's I/O and result shape. Point
// reviewers to the product implementation as well as the recorded binding.
const productAdapters = new Map([
  ["plugins/model-cli/tests/orca-transcript-regions.mjs", ["plugins/model-cli/src/transcript-regions.ts",
    "同步原测通过文件读取适配器驱动同一分块算法，异步用例直接调用产品读取器"]],
  ["plugins/model-cli/tests/orca-opencode-pages.mjs", ["plugins/model-cli/src/opencode-transcript.ts",
    "验证 SQLite 分页、会话信号和独立省略记录，界面仅沿用现有历史不完整状态"]],
]);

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
    const binding = relative(repoRoot, target).replaceAll("\\", "/");
    assert(binding.startsWith("plugins/model-cli/"), "Unexpected binding: " + target);
    const [implementation, boundary] = productAdapters.get(binding) ?? [binding];
    const key = row => input.test + "::" + [row.group.replaceAll(" > ", " "), row.title].filter(Boolean).join(" ");
    const byName = Map.groupBy(suite.cases, key);
    for (const row of suite.cases) {
      // Dynamic titles, conditional cases and repeated names need their own
      // expansion evidence. Never credit the containing file indiscriminately.
      if (row.unmatched || row.flags || byName.get(key(row)).length !== 1 || !cases.has(key(row))) continue;
      evidence.set(row.id, { status: "passed", implementation, source: "protocol",
        note: "同版本原测两端通过，已核对导入路径及完整测试名" + (boundary ? "。" + boundary : "") });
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
      const result = approvedUpgrade(row, local) ? local : functional.get(row.id) ?? local;
      const direct = protocol.get(row.id);
      const evidence = [functional.get(row.id), local, direct].filter(Boolean);
      const failed = evidence.some(item => item.status === "failed");
      const reviewed = row.status !== "待核验";
      const implementation = direct?.implementation ?? result?.implementation ??
        implementations.get(row.file.split("/").at(-1).replace(/\.test\.ts$/, ""));
      const primary = direct ?? result;
      const upgrade = approvedUpgrade(row, primary);
      if ((!reviewed || upgrade) && !failed && !row.unmatched && implementation && evidence.length) {
        const status = direct ? "原断言通过" : result.status === "passed" ? "行为用例通过" : "部分验证";
        const note = (upgrade ? "原记录「" + row.note + "」。补验结果：" : "") + primary.note;
        proposals.set(row.id, { status, implementation, note, ...(upgrade && { upgrade: primary.source }) });
      }
      const decision = failed ? "本批失败" : row.unmatched ? "源码待复核" :
        proposals.get(row.id)?.status ?? (reviewed ? row.status : evidence.length ? "执行结果待复核" :
          suite.native ? "原生入口待核验" : bindings ? "同名导出待双跑" :
          hits.length ? "候选实现待核验" : "未找到可靠候选");
      return { id: row.id, module: row.module, file: row.file, line: row.line, group: row.group, title: row.title,
        hash: row.hash, flags: row.flags, symbols: row.symbols, previous: row.status, decision, evidence,
        implementation: proposals.get(row.id)?.implementation ?? row.implementation, note: row.note, candidates: hits };
    });
    const unresolved = entries.filter(e => e.previous === "待核验" && !proposals.has(e.id));
    return { file: suite.file, module: entries[0].module, bindings, exact, native: suite.native,
      count: entries.length, remaining: unresolved.length,
      withCandidate: unresolved.filter(e => e.candidates.length).length, entries };
  });
  const rows = queues.flatMap(q => q.entries);
  const summarize = list => ({
    total: list.length, prior: list.filter(r => r.previous !== "待核验").length,
    added: list.filter(r => proposals.has(r.id) && r.previous === "待核验").length,
    upgraded: list.filter(r => proposals.get(r.id)?.upgrade).length, decisions: counts(list.map(r => r.decision)),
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
    const fields = row.fields.slice();
    if (change.upgrade) {
      assert(approvedUpgrade(row, { source: change.upgrade, status: "passed" }));
      assert.equal(change.status, change.upgrade === "protocol" ? "原断言通过" : "行为用例通过");
      assert(change.note.includes(row.note));
    } else {
      assert.equal(row.status, "待核验");
      assert(!fields[9] && !fields[10] && !row.unmatched);
    }
    fields[1] = change.status;
    fields[9] = change.implementation;
    fields[10] = change.note;
    lines[i + 1] = csvLine(fields);
  }
  return lines.join(catalog.source.includes("\r\n") ? "\r\n" : "\n");
}
