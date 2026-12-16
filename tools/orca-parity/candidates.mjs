import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";

const git = promisify(execFile);
const symbolWeight = 3;
const nameBoost = 1.5;
const scopeBoost = 1.14;
const skip = new Set(`
  across against and any another are back before both but can could did does
  each even every first for from has have how into its just last leave let
  many may more most must never next none not nothing now off once one only
  other out over own per same should still than that the their then this
  those through two under until use using was what when where which while
  will with without yet
  after case check describe expect false function get import mock new
  null object return set string test tests true undefined value vitest
  apps component desktop e2e index main orca orcad packages plugins
  renderer shared spec src unit utils yomni
`.trim().split(/\s+/));

// Scope boosts a lexical hit. A module label alone cannot establish a match.
const scopes = new Map([
  ["模型与会话", /^(model|agent|conversation|composer|run|history|pi-agent)/],
  ["终端与远程", /^(terminal|ssh|executors)/],
  ["Git 与工作区", /^(git|project|worktree|workspace)/],
  ["机器人与自动化", /^(assistant|automation|workflow|scheduler|channels)/],
  ["浏览器", /^(browser|web-computer-tools|computer-use)/],
  ["桌面界面", /^(ui|workbench|settings)/],
  ["文件与数据", /^(file|storage|knowledge)/],
  ["云端与连接器", /^(connectors|channels|user-accounts)/],
  ["插件、技能与工具", /^(plugin|skills|extensions)|-tools$/],
]);

function words(text) {
  const parts = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .toLowerCase().match(/[a-z][a-z0-9]*/g) ?? [];
  const result = new Set();
  for (let term of parts) {
    if (term.length < 3 || term.length > 48 || /\d{5}/.test(term) || skip.has(term)) continue;
    if (term.length > 4 && term.endsWith("ies") && term !== "cookies") term = term.slice(0, -3) + "y";
    else if (term.length > 3 && /[^sui]s$/.test(term) && term !== "windows") term = term.slice(0, -1);
    if (!skip.has(term)) result.add(term);
  }
  return result;
}

function stem(path) {
  return basename(path).replace(/(?:\.(?:test|spec|unit|e2e))*\.[^.]+$/i, "");
}

function query(row) {
  const terms = new Map();
  // Keep terms originating in a filename, test group or imported symbol
  // separate from incidental words in the assertion description.
  const add = (text, weight) => {
    for (const term of words(text)) terms.set(term, Math.max(terms.get(term) ?? 0, weight));
  };
  const file = row.file.replaceAll("\\", "/");
  add(file.split("/").slice(-3, -1).join("/"), 0.6);
  add(row.title, 1);
  add(row.group, 1.3);
  add(row.symbols.join(" "), 1.5);
  const filename = words(stem(file));
  for (const term of filename) terms.set(term, 1.6);
  // Whole multiword symbols are better evidence than any one component.
  for (const symbol of row.symbols) {
    if (words(symbol).size >= 2) terms.set(symbol, symbolWeight);
  }
  return { terms, filename };
}

async function trackedFiles(root) {
  // Stage zero regular files only. Exclude parity infrastructure: it names
  // the reference suites verbatim and would swamp the actual implementations.
  const { stdout } = await git("git", ["ls-files", "--stage", "-z"], {
    cwd: root, maxBuffer: 32 * 1024 * 1024,
  });
  return stdout.split("\0")
    .filter(line => /^100(?:644|755) [a-f0-9]+ 0\t/.test(line))
    .map(line => line.slice(line.indexOf("\t") + 1))
    .filter(path => /\.(?:[cm]?[jt]sx?|css|py|rs|swift|kt)$/i.test(path) &&
      !/(?:^|\/)(?:node_modules|dist|artifacts|__fixtures__|fixtures|generated|third-party|orca-parity|vendor|reference|locales)\//.test(path) &&
      !/(?:\.min|\.generated|\.d|[-.]fixture)\.[^.]+$/.test(path) &&
      !/(?:^|\/)orca-[^/]+\.mjs$/.test(path));
}

async function buildIndex(root, postings) {
  const paths = await trackedFiles(root);
  let count = 0;
  for (let i = 0; i < paths.length; i += 24) {
    await Promise.all(paths.slice(i, i + 24).map(async path => {
      const text = await readFile(join(root, path), "utf8").catch(error => {
        if (error.code !== "ENOENT") throw error;
      });
      if (!text?.trim()) return;
      const terms = words(text);
      const names = words(stem(path));
      const doc = { path, owner: path.split("/")[1], size: terms.size, names };
      count++;
      for (const identifier of text.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) ?? []) {
        if (postings.has(identifier)) terms.add(identifier);
      }
      for (const term of names) terms.add(term);
      for (const term of terms) postings.get(term)?.push(doc);
    }));
  }
  return count;
}

function rank(module, { terms, filename }, postings, count) {
  const scores = new Map();
  let possible = 0;
  for (const [term, weight] of terms) {
    const files = postings.get(term);
    if (files.length > Math.max(12, count * 0.18) || (weight === symbolWeight && !files.length)) continue;
    const idf = Math.log(1 + count / (files.length + 1));
    const importance = idf * weight;
    possible += importance;
    for (const doc of files) {
      const hit = scores.get(doc) ?? { total: 0, anchors: 0, named: 0, symbol: false, terms: [] };
      const named = doc.names.has(term);
      hit.total += importance * (named ? nameBoost : 1);
      if (weight > 1) {
        hit.anchors++;
        if (named) hit.named++;
        if (weight === symbolWeight) hit.symbol = true;
      }
      hit.terms.push(term);
      scores.set(doc, hit);
    }
  }
  const results = [];
  for (const [doc, hit] of scores) {
    if (hit.anchors < 2 || (!hit.symbol && hit.named === 0 && hit.anchors < 3)) continue;
    // Shared helpers (createRoot, runProcess, ...) are often imported by
    // unrelated suites. Require corroboration from the feature under test.
    if (filename.size && !hit.terms.some(term => filename.has(term))) continue;
    const scope = scopes.get(module)?.test(doc.owner) ? scopeBoost : 1;
    const lengthPenalty = Math.max(1, Math.sqrt(doc.size / 400));
    const relevance = (hit.total * scope) / (possible * lengthPenalty);
    if (relevance < (hit.symbol || hit.named >= 2 ? 0.4 : 0.58)) continue;
    results.push({
      path: doc.path,
      // Normalize against the maximum combined basename and scope boost.
      score: Math.round(100 * relevance / (nameBoost * scopeBoost)),
      terms: hit.terms.sort(),
    });
  }
  return results.sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).slice(0, 3);
}

/** Lexical triage only. A score ranks files for review and never asserts parity. */
export async function findCandidates(rows, repoRoot) {
  if (!rows.length) return new Map();
  const queries = rows.map(query);
  const postings = new Map();
  for (const { terms } of queries) {
    for (const term of terms.keys()) if (!postings.has(term)) postings.set(term, []);
  }
  const count = await buildIndex(repoRoot, postings);
  return new Map(rows.map(({ id, module }, i) => [id, rank(module, queries[i], postings, count)]));
}
