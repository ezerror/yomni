import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { open, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { availableParallelism } from "node:os";
import { runDesktopChecks } from "./desktop.mjs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { sourceCommit } from "../../apps/desktop/tests/desktop/orca-functional-cases.mjs";
import { productExports } from "./bindings.mjs";
import { findCandidates } from "./candidates.mjs";
import { csvLine, git, loadCatalog, readRows, sha256 } from "./catalog.mjs";
import { readFunctionalEvidence } from "./evidence.mjs";
import { buildReport, protocolEvidence, updatedCsv } from "./report.mjs";
import { classify, scopeReport } from "./scope.mjs";
import { regressionFiles, verifyRegression, regressionEvidence } from "./cli-regression.mjs";
import { deliveryEvidence } from "./delivery.mjs";

const { values } = parseArgs({ options: {
  orca: { type: "string" }, catalog: { type: "string" }, output: { type: "string" },
  run: { type: "string", default: "scan" }, deps: { type: "string" },
  suite: { type: "string", multiple: true, default: [] },
  evidence: { type: "string", multiple: true, default: [] },
  apply: { type: "boolean", default: false },
} });
const repo = fileURLToPath(new URL("../../", import.meta.url));
const root = values.orca ? resolve(values.orca) : resolve(repo, "../reference-repos/orca");
const catalogPath = values.catalog ? resolve(values.catalog) : resolve(repo, "../yomni-docs/development/orca-test-catalog.csv");
const mode = values.run;
assert(["scan", "generated", "suite", "cli", "functional", "regression", "delivery", "recovery", "terminal", "desktop", "all"].includes(mode), "Unknown --run mode");
assert.equal(mode === "suite", Boolean(values.suite.length), "Use --run suite with one or more --suite <source path>");
assert(!values.apply || (mode !== "scan" && mode !== "terminal" && !values.evidence.length), "--apply requires fresh runs only");
const started = performance.now();
const catalog = await loadCatalog(catalogPath, root, sourceCommit);
assert(!catalog.rows.some(r => r.unmatched), "Catalog declaration drift. Reconcile hashes before recording results.");
assert.equal(git(root, "diff", "--name-only", "HEAD", "--"), "", "Orca checkout has tracked changes");
const artifacts = resolve(repo, "apps/desktop/artifacts/desktop");
await mkdir(artifacts, { recursive: true });
const out = values.output ? resolve(values.output) : await mkdtemp(join(artifacts, "orca-bulk-"));
if (values.output) await mkdir(out);
console.log("Batch output", out);

async function run(name, args, cwd = repo, env = process.env) {
  const path = join(out, name + ".log");
  const log = await open(path, "wx");
  try {
    const child = spawn(process.execPath, args, {
      cwd, env, shell: false, windowsHide: true, stdio: ["ignore", log.fd, log.fd],
    });
    await new Promise((done, reject) => {
      child.on("error", reject);
      child.on("close", (code, signal) => {
        if (code === 0) done();
        else reject(new Error(name + " failed (" + (signal ?? code) + "). See " + path));
      });
    });
  } finally {
    await log.close();
  }
  console.log("Completed", name);
}

const jobs = [];
const files = [...values.evidence];
let cli;
let regression;
let desktop;
// Run native child assertions before the high fan-out plugin and protocol jobs.
if (process.platform === "win32" && (mode === "regression" || mode === "all")) {
  const cwd = join(repo, "apps/desktop");
  const suite = "tests/process-adapter-argv.test.ts";
  const output = join(out, "pty.json");
  await run("pty", ["tools/test-host.mjs", suite, "--reporter=json", "--outputFile=" + output], cwd);
  desktop = verifyRegression(JSON.parse(await readFile(output, "utf8")), cwd, [suite]);
}
const workspaces = [
  ["model-cli", regressionFiles],
  ["conversation-views", [
    "tests/compact-tool-card.test.tsx", "tests/conversation-find.test.ts", "tests/orca-codex-file-change.test.tsx",
    "tests/model-run-error.test.ts", "tests/run-start-receipt.test.ts",
    "tests/catalog-content-invalidation.test.ts",
    "tests/command-display.test.ts", "tests/process-projection.test.ts", "tests/process-tool-state.test.ts",
  ]],
  ["conversation-workflow", ["tests/workflow.test.ts"]],
  ["terminal", ["tests/readonly-shell-command.test.ts"]],
  ["runs", [
    "tests/run-storage-reconciliation.test.ts", "tests/run-queue-continuation.test.ts",
    "tests/run-submissions.test.ts", "tests/conversation-input.test.ts",
    "tests/run-continuations.test.ts", "tests/cli-tool-images.test.ts", "tests/tool-projection.test.ts",
  ]],
];
const suites = new Map();
if (mode === "regression" || mode === "all") {
  for (const [workspace, selected] of workspaces) jobs.push(async () => {
    const cwd = join(repo, "plugins", workspace);
    const name = workspace === "model-cli" ? "regression" : workspace;
    const output = join(out, name + ".json");
    await run(name, [join(repo, "node_modules/vitest/vitest.mjs"), "run", ...selected,
      // Multiple Vitest pools plus the reference suite share this machine.
      "--maxWorkers=" + (workspace === "model-cli" ? Math.max(1, Math.floor(availableParallelism() / 2)) : 3),
      "--reporter=json", "--outputFile=" + output], cwd, {
      ...process.env, YOMNI_ORCA_CODEX_RECORDINGS: join(root, "src/main/codex/__fixtures__"),
    });
    suites.set(workspace, verifyRegression(JSON.parse(await readFile(output, "utf8")), cwd, selected));
  });
}
if (mode === "all" || mode === "functional") {
  const dir = join(out, "functional");
  files.push(join(dir, "functional-report.json"));
  jobs.push(() => run("functional", ["apps/desktop/tests/desktop/orca-functional-batch.mjs", "--output", dir]));
}
if (["generated", "suite", "cli", "all"].includes(mode)) jobs.push(async () => {
  const args = ["plugins/model-cli/tests/orca-protocol-parity.mjs", root];
  if (values.deps) args.push(resolve(values.deps));
  if (mode === "generated") args.push("--generated");
  if (mode === "suite") args.push("--suite", ...values.suite);
  await run("protocol", args);
  const log = await readFile(join(out, "protocol.log"), "utf8");
  const line = log.trim().split(/\r?\n/).findLast(line => line.startsWith('{"matched":'));
  assert(line, "Missing protocol completion record");
  cli = JSON.parse(line);
});
const results = await Promise.allSettled(jobs.map(job => job()));
for (const result of results) if (result.status === "rejected") throw result.reason;
if (suites.size) {
  regression = suites.get("model-cli");
  assert(regression && suites.size === workspaces.length);
  for (const [name, suite] of suites) {
    if (suite === regression) continue;
    for (const [path, names] of suite.tests) regression.tests.set(name + "/" + path, names);
    regression.count += suite.count;
  }
}
const [functional, candidates, targets] = await Promise.all([
  readFunctionalEvidence(catalog.rows, repo, files, root),
  findCandidates(catalog.rows, repo), productExports(repo),
]);
const protocol = protocolEvidence(catalog, cli, repo);
const plugin = regression ? regressionEvidence(regression, catalog, desktop) : new Map();
// Interactive acceptance is opt-in. Prepare the immutable locked snapshot
// once; each child still creates its own profile, workspace and local model.
const interactive = mode === "desktop" || mode === "recovery" || mode === "delivery";
const desktopChecks = [];
if (interactive || mode === "terminal") {
  assert.equal(process.platform, "win32", "Desktop checks require Windows");
  assert(!process.env.YOMNI_E2E_PLUGINS, "Desktop evidence requires locked plugins");
  if (interactive) assert(process.env.YOMNI_E2E_CODEX && (await stat(process.env.YOMNI_E2E_CODEX)).isFile(),
    "Set YOMNI_E2E_CODEX to the local Codex executable");
  const { prepareBundledPlugins } = await import("../bundled-plugins.mjs");
  const plugins = await prepareBundledPlugins();
  const launch = (name, args) => run(name, args, repo, {
    ...process.env, YOMNI_E2E_ARTIFACTS: out, YOMNI_E2E_PLUGINS: plugins,
  });
  desktopChecks.push(...await runDesktopChecks(mode, out, launch));
  if (mode === "delivery" || mode === "desktop") {
    for (const [id, check] of deliveryEvidence(catalog, desktopChecks)) plugin.set(id, check);
  }
  if (mode === "recovery" || mode === "desktop") {
    const imageId = "dbef1a5c84dad551";
    const imageRow = catalog.rows.find(row => row.id === imageId);
    assert(imageRow?.file === "src/main/acp/timeline/acp-tool-images.test.ts" &&
      imageRow.line === 59, "Unexpected ACP image declaration");
    plugin.set(imageId, {
      status: "passed", source: "recovery",
      implementation: "plugins/runs/src/cli-tool-images.ts",
      matched: ["recovery-images"],
      note: "真实桌面接收本机 ACP 多次通知。无路径图片只写一次，记录和事件保留引用。预览后重启核对同一附件，未重发，删除后回收。使用附件编号，完成通知时落盘。",
    });
    const id = "ded0c0728a4f5976";
    const row = catalog.rows.find(r => r.id === id);
    assert(row?.file === "src/shared/agent-hook-listener/providers/codex/codex-async-questions.test.ts" &&
      row.line === 10, "Unexpected async question declaration");
    plugin.set(id, {
      status: "partial", source: "recovery",
      implementation: "plugins/conversation-views/ui/features/conversations/useConversationActivity.ts",
      matched: ["recovery-catalog"],
      note: "受控 Codex App Server 与真实桌面。三问逐项输入，审批撤回和独立工具结束后仍停在未答问题，原编号仅提交一次。未测 TUI 的 PostToolUse 钩子和跳题。",
    });
  }
  if (desktopChecks.length)
    await writeFile(join(out, "desktop.json"), JSON.stringify(desktopChecks, null, 2) + "\n");
}
const { rows, summary, proposals, backlog } = buildReport(catalog, candidates, targets, functional, protocol, plugin);
for (const row of rows) row.scope = classify(row);
const scope = scopeReport(rows);
const editable = updatedCsv(catalog, proposals);
assert.equal(readRows(editable).length, rows.length);
for (const path of new Set([...proposals.values()].map(p => p.implementation)))
  assert((await stat(join(repo, path))).isFile(), "Missing implementation " + path);
const meta = {
  orca: catalog.revision, yomni: git(repo, "rev-parse", "HEAD"),
  changedFiles: git(repo, "diff", "--name-only", "HEAD", "--").split("\n").filter(Boolean),
  catalogSha256: sha256(catalog.source), mode,
  pluginSuites: regression?.tests.size ?? 0,
  pluginCases: regression?.count ?? 0, hostCases: desktop?.count ?? 0, pluginMappings: plugin.size,
  deliveryCases: desktopChecks.filter(item => item.name.startsWith("delivery-")).length,
  recoveryCases: desktopChecks.filter(item => item.name.startsWith("recovery-")).length,
  terminalCases: desktopChecks.filter(item => item.name.startsWith("terminal-")).length,
  functional: functional.size, dualCases: cli?.matched ?? 0, dualFiles: cli?.inputs.length ?? 0,
  durationSeconds: Math.round((performance.now() - started) / 100) / 10,
  ...summary, scope: scope.summary,
};
const csv = lines => "\uFEFF" + lines.map(line => csvLine(line.map(v => /^[=+@\-\t\r]/.test(String(v)) ?
  "'" + v : v))).join("\r\n") + "\r\n";
const review = [["模块", "追踪编号", "已有证据", "本批结论", "Orca 文件", "行", "测试组", "行为",
  "被测符号", "已验证路径", "候选一", "候选二", "候选三", "证据说明", "适用性", "CLI 专项", "筛选依据", "验收状态"],
  ...rows.map(r => [r.module, r.id, r.previous, r.decision, r.file, r.line, r.group, r.title,
    r.symbols.join(" "), r.implementation ?? "", ...[0, 1, 2].map(i => r.candidates[i]?.path ?? ""),
    r.evidence.flatMap(e => [e.note, ...(e.limitations ?? [])]).join(" / ") || r.note,
    r.scope.category, r.scope.axis ?? "", r.scope.reason, r.scope.result])];
const byId = new Map(review.slice(1).map(line => [line[1], line]));
const queue = [["模块", "Orca 文件", "未核验", "有候选", "精确导出映射（待审查）", "平台"],
  ...backlog.map(q => [q.module, q.file, q.remaining, q.withCandidate, q.bindings ? JSON.stringify(q.bindings) : "",
    q.native ? "原生" : "JS/TS"])];
await Promise.all([
  writeFile(join(out, "summary.json"), JSON.stringify(meta, null, 2) + "\n"),
  writeFile(join(out, "cases.jsonl"), rows.map(r => JSON.stringify(r)).join("\n") + "\n"),
  writeFile(join(out, "review.csv"), csv(review)), writeFile(join(out, "queue.csv"), csv(queue)),
  writeFile(join(out, "cli-queue.csv"), csv([review[0], ...scope.queue.map(r => byId.get(r.id))])),
  writeFile(join(out, "catalog.next.csv"), editable),
]);
if (rows.some(r => r.decision === "本批失败")) throw new Error("Failures recorded. Original catalog unchanged.");
if (values.apply && proposals.size) {
  const temp = catalogPath + "." + process.pid + ".tmp";
  await writeFile(temp, editable, { flag: "wx" });
  try {
    assert.equal(await readFile(catalogPath, "utf8"), catalog.source, "Catalog changed during run");
    await rename(temp, catalogPath);
  } finally {
    await rm(temp, { force: true });
  }
}
console.log(JSON.stringify({ ...meta, modules: undefined, applied: values.apply ? proposals.size : 0,
  report: relative(repo, join(out, "summary.json")) }));
