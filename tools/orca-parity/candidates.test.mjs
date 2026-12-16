import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { findCandidates } from "./candidates.mjs";

async function repository(t, files) {
  const root = await mkdtemp(join(tmpdir(), "yomni 候选检索 "));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "--quiet");
  git("add", ".");
  return root;
}

const reference = {
  id: "sample",
  module: "模型与会话",
  file: "src/main/codex/structured/catalog/codex-usage-limits.test.ts",
  title: "reports a weekly usage limit",
  group: "Codex",
  symbols: ["CodexUsageLimits"],
};

test("retrieves implementation and tests by exact symbols, with no reference fixtures or untracked files", async t => {
  const source = "export class CodexUsageLimits { weekly() {} }";
  const implementation = "plugins/model-cli/src/protocols/codex-usage-limits.ts";
  const regression = "plugins/model-cli/tests/quota.test.ts";
  const root = await repository(t, {
    [implementation]: source,
    [regression]: "it('reports weekly quotas', () => new CodexUsageLimits());",
    "plugins/model-cli/tests/orca-protocol-parity.mjs": source,
    "plugins/model-cli/tests/fixtures/codex-usage-limits.ts": source,
    "tools/orca-parity/index.mjs": source,
    "apps/desktop/src/generated/codex-usage-limits.ts": source,
  });
  await writeFile(join(root, "codex-usage-limits.ts"), source);
  const candidates = await findCandidates([reference], root);
  const hits = candidates.get(reference.id);
  assert.deepEqual(hits.map(hit => hit.path), [implementation, regression]);
  for (const hit of hits) {
    assert.ok(hit.terms.includes("CodexUsageLimits"));
    assert.ok(hit.score > 0 && hit.score <= 100);
    assert.deepEqual(Object.keys(hit).sort(), ["path", "score", "terms"]);
  }
});

test("matches path words across acronym and case boundaries, prioritizes domain and limits ties deterministically", async t => {
  const root = await repository(t, {
    "apps/desktop/src/pty-transport.ts": "export const available = true;",
    "plugins/terminal/src/pty-transport.ts": "export const available = true;",
    "plugins/terminal/src/PTYTransport.ts": "export const available = true;",
    "plugins/terminal/tests/pty-transport.test.ts": "it('available', () => {});",
    "plugins/terminal/src/missing.ts": "export const PTYTransport = {}",
  });
  await rm(join(root, "plugins/terminal/src/missing.ts"));
  const row = {
    id: "pty", module: "终端与远程", file: "src\\main\\pty-transport.test.ts",
    title: "available", group: "", symbols: [],
  };
  const first = await findCandidates([row], root);
  assert.deepEqual(first, await findCandidates([row], root));
  const hits = first.get("pty");
  assert.equal(hits.length, 3);
  assert.ok(hits.every(hit => hit.path.startsWith("plugins/terminal/")));
  assert.ok(hits.every(hit => hit.terms.includes("pty") && hit.terms.includes("transport")));
});

test("leaves generic, unsupported and single-word matches empty even in the same module", async t => {
  const root = await repository(t, {
    "plugins/model-cli/src/codex.ts": "export const entry = 'reports weekly';",
    "plugins/model-cli/src/another.ts": "export const handler = true;",
  });
  const rows = [
    reference,
    { ...reference, id: "empty", file: "index.test.ts", title: "uses the file", group: "", symbols: [] },
    { ...reference, id: "unknown", file: "unknown.test.ts", title: "write draft", group: "", symbols: [] },
  ];
  assert.deepEqual(await findCandidates(rows, root), new Map(rows.map(row => [row.id, []])));
});

test("a common helper cannot create a match without evidence of the feature", async t => {
  const root = await repository(t, {
    "apps/desktop/src/main.tsx": "export function createRoot() { return 'current'; }",
    "plugins/terminal/ui/terminal-layers.tsx": "createRoot(current);",
  });
  const row = {
    id: "slack", module: "云端与连接器", file: "SlackSetupProblem.test.tsx",
    title: "current", group: "", symbols: ["createRoot"],
  };
  assert.deepEqual((await findCandidates([row], root)).get(row.id), []);
});
