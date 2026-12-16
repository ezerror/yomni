import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import ts from "typescript";

export const sha256 = value => createHash("sha256").update(value).digest("hex");
const headers = ["模块初分", "证据状态", "追踪编号", "测试组", "行为或条件（原题）",
  "Orca 测试路径", "行号", "参数化或条件", "直接断言调用数（估算）",
  "已核对的 Yomni 实现", "证据边界", "源码片段 SHA-256"];

// This catalog always quotes every field. Keep empty columns, embedded
// separators and double quotes when rebuilding the external evidence table.
export function readRows(text) {
  const lines = text.replace(/^\uFEFF/, "").trimEnd().split(/\r?\n/);
  const ids = new Set();
  const parse = line => {
    const values = Array.from(line.matchAll(/"((?:[^"]|"")*)"(?=,|$)/g),
      ([, value]) => value.replaceAll('""', '"'));
    assert.equal(values.length, headers.length, "Invalid column count");
    assert.equal(csvLine(values), line, "Invalid quoting");
    return values;
  };
  assert.deepEqual(parse(lines.shift()), headers);
  return lines.map(raw => {
    const fields = parse(raw);
    const [module, status, id, group, title, file, line, flags, , implementation, note, hash] = fields;
    assert(id && !ids.has(id), "Duplicate or missing ID " + id);
    ids.add(id);
    assert(file && !/[:\\\0]|(?:^|\/)\.\.(?:\/|$)|^\//.test(file), "Invalid source path");
    assert(/^[1-9]\d*$/.test(line) && /^[a-f0-9]{64}$/.test(hash), "Invalid source identity " + id);
    return { id, module, status, group, title, file, line: Number(line), flags, implementation,
      note, hash, fields, symbols: [] };
  });
}

export const csvLine = values => values.map(value => '"' + String(value).replaceAll('"', '""') + '"').join(",");

export function git(root, ...args) {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).trimEnd();
}

export function syntax(file, source) {
  return ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
}

export function importsOf(tree) {
  const imports = [];
  for (const node of tree.statements) {
    if (!ts.isImportDeclaration(node) || node.importClause?.isTypeOnly) continue;
    const spec = node.moduleSpecifier.text;
    if (spec === "vitest" || spec.startsWith("node:")) continue;
    const clause = node.importClause;
    const bindings = clause?.namedBindings;
    const named = bindings && ts.isNamedImports(bindings);
    const names = named ? bindings.elements.filter(el => !el.isTypeOnly)
      .map(el => ({ name: (el.propertyName ?? el.name).text, local: el.name.text })) : [];
    if (named && !names.length && !clause.name && bindings.elements.length) continue;
    imports.push({ spec, names, direct: Boolean(named && !clause.name && names.length) });
  }
  return imports;
}

export function exportsOf(tree) {
  const names = new Set();
  for (const node of tree.statements) {
    if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.exportClause &&
        ts.isNamedExports(node.exportClause)) {
      for (const el of node.exportClause.elements) if (!el.isTypeOnly) names.add(el.name.text);
    }
    if (!node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) ||
        node.modifiers.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)) continue;
    if (ts.isVariableStatement(node)) {
      for (const d of node.declarationList.declarations) if (ts.isIdentifier(d.name)) names.add(d.name.text);
    } else if ((ts.isClassDeclaration(node) || ts.isFunctionDeclaration(node) ||
        ts.isEnumDeclaration(node)) && node.name) names.add(node.name.text);
  }
  return names;
}

// Only suggest exact, unambiguous named exports. Never execute a suite based
// on name similarity. Approved suites are selected by the parity runner.
export function bindImports(imports, targets) {
  if (!imports.length || imports.some(i => !i.direct || !i.spec.startsWith("."))) return;
  const bindings = new Map();
  for (const { spec, names } of imports) {
    const matches = targets.filter(t => names.every(({ name }) => t.exports.has(name)));
    if (matches.length !== 1) return;
    if (bindings.has(spec) && bindings.get(spec) !== matches[0].path) return;
    bindings.set(spec, matches[0].path);
  }
  return Object.fromEntries(bindings);
}

export async function loadCatalog(catalogPath, orcaRoot, expectedCommit) {
  const source = await readFile(catalogPath, "utf8");
  const rows = readRows(source);
  const revision = git(orcaRoot, "rev-parse", "HEAD");
  assert.equal(revision, expectedCommit, "Orca revision differs from the catalog");
  const tracked = new Set(git(orcaRoot, "ls-files", "-z").split("\0"));
  const changed = new Set(git(orcaRoot, "diff", "--name-only", "-z", "HEAD", "--").split("\0"));
  const suites = [];
  for (const [file, cases] of Map.groupBy(rows, r => r.file)) {
    assert(tracked.has(file) && !changed.has(file), "Missing or modified test source " + file);
    const text = await readFile(join(orcaRoot, file), "utf8");
    const suite = { file, cases, hash: sha256(text), imports: [], native: !/\.[cm]?[tj]sx?$/.test(file) };
    suites.push(suite);
    if (suite.native) {
      // Native checks are identified by the pinned git source and line,
      // never by a JS AST or a generated Vitest result.
      const lines = text.split(/\r?\n/);
      for (const row of cases) assert(lines[row.line - 1]?.trim(), "Missing native check " + row.id);
      continue;
    }
    const tree = syntax(file, text);
    suite.imports = importsOf(tree);
    const names = new Map(suite.imports.flatMap(i => i.names.map(n => [n.local, n.name])));
    const byLine = Map.groupBy(cases, r => r.line);
    const found = new Set();
    function visit(node) {
      if (ts.isCallExpression(node)) {
        const line = tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
        const expected = byLine.get(line);
        if (expected) {
          const hash = sha256(node.getText(tree).replaceAll("\r\n", "\n"));
          const row = expected.find(r => r.hash === hash && !found.has(r));
          if (row) {
            found.add(row);
            const used = new Set();
            function collect(child) {
              if (ts.isIdentifier(child) && names.has(child.text)) used.add(names.get(child.text));
              ts.forEachChild(child, collect);
            }
            collect(node);
            row.symbols = used.size ? [...used] : [...new Set(names.values())];
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(tree);
    for (const row of cases) if (!found.has(row)) row.unmatched = true;
  }
  return { revision, rows, suites, source };
}
