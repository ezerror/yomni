import { readFile, writeFile, mkdir, readdir, unlink } from "node:fs/promises";
import { dirname, join, relative, resolve, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import ts from "typescript";

const plugin = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(plugin, "../..");
const packages = join(repo, "packages");
const skill = join(plugin, "skills/plugin-development");
const names = ["contracts", "plugin-sdk"];
// Emit signatures from current source, including inferred SDK return types. Never ship implementation bodies.
const config = ts.readConfigFile(
  join(repo, "apps/desktop/tsconfig.json"),
  ts.sys.readFile,
);
if (config.error)
  throw new Error(
    ts.flattenDiagnosticMessageText(config.error.messageText, "\n"),
  );
const parsed = ts.parseJsonConfigFileContent(
  config.config,
  ts.sys,
  join(repo, "apps/desktop"),
);
const output = join(plugin, ".development-types");
const program = ts.createProgram(
  names.flatMap((name) =>
    ts.sys.readDirectory(join(packages, name, "src"), [".ts", ".tsx"]),
  ),
  {
    ...parsed.options,
    noEmit: false,
    declaration: true,
    declarationMap: false,
    emitDeclarationOnly: true,
    noEmitOnError: true,
    rootDir: packages,
    outDir: output,
  },
);
const diagnostics = ts.getPreEmitDiagnostics(program);
if (diagnostics.length)
  throw new Error(
    ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCanonicalFileName: (p) => p,
      getCurrentDirectory: () => repo,
      getNewLine: () => "\n",
    }),
  );
const declarations = new Map();
const result = program.emit(undefined, (file, content) => {
  const [name, src, ...rest] = relative(output, file).split(/[\\/]/);
  if (!names.includes(name) || src !== "src" || !file.endsWith(".d.ts"))
    throw new Error("Unexpected public declaration output");
  declarations.set(
    `${name}/${rest.join("/").replace(/\.d\.ts$/, "")}`,
    content,
  );
});
if (result.emitSkipped) throw new Error("Could not emit public API reference");
const aliases = new Map();
const versions = {};
for (const name of names) {
  const pkg = JSON.parse(
    await readFile(join(packages, name, "package.json"), "utf8"),
  );
  versions[pkg.name] = pkg.version;
  for (const [entry, value] of Object.entries(pkg.exports)) {
    const collect = (value, conditions = []) => {
      if (!value || typeof value !== "object") return;
      if (value.types) {
        const target = value.types
          .replace(/^\.\/dist\/types\//, "")
          .replace(/\.d\.ts$/, "");
        const key = `${name}/${target}`;
        aliases.set(key, [
          ...(aliases.get(key) ?? []),
          {
            path: pkg.name + (entry === "." ? "" : entry.slice(1)),
            conditions,
          },
        ]);
      }
      for (const [condition, nested] of Object.entries(value)) {
        if (condition !== "types") collect(nested, [...conditions, condition]);
      }
    };
    collect(value);
  }
}
const entries = [];
const generatedPaths = new Set();
const visited = new Set();
const pending = [...aliases.keys()];
while (pending.length) {
  const key = pending.shift();
  if (visited.has(key)) continue;
  visited.add(key);
  const content = declarations.get(key);
  if (!content) throw new Error(`Public declaration missing: ${key}`);
  const specifiers = new Set();
  const scan = (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    )
      specifiers.add(node.moduleSpecifier.text);
    if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    )
      specifiers.add(node.argument.literal.text);
    ts.forEachChild(node, scan);
  };
  scan(
    ts.createSourceFile(key + ".d.ts", content, ts.ScriptTarget.Latest, true),
  );
  const dependencies = [...specifiers]
    .filter((value) => value.startsWith("."))
    .map((value) =>
      posix.normalize(
        posix.join(posix.dirname(key), value.replace(/\.[cm]?js$/, "")),
      ),
    );
  pending.push(...dependencies);
  const path = `api/${key}.d.ts`;
  generatedPaths.add(path);
  await mkdir(dirname(join(skill, path)), { recursive: true });
  await writeFile(join(skill, path), content);
  const publicImports = aliases.get(key) ?? [];
  const first = publicImports[0];
  entries.push({
    id: `types/${key}`,
    section: "types",
    title: first
      ? first.path +
        (first.conditions.length ? ` (${first.conditions.join(", ")})` : "")
      : key,
    imports: [...new Set(publicImports.map((value) => value.path))],
    conditions: publicImports,
    dependencies: dependencies.map((id) => `types/${id}`),
    path,
    content,
  });
}
// Remove only stale generated files, without following directory links or recursive deletion.
async function prune(prefix) {
  for (const entry of await readdir(join(skill, prefix), {
    withFileTypes: true,
  })) {
    if (entry.isSymbolicLink())
      throw new Error("Generated reference directory contains a link");
    const path = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) await prune(path);
    else if (!generatedPaths.has(path)) await unlink(join(skill, path));
  }
}
await prune("api");
for (const section of ["guides", "examples"]) {
  const dir = join(skill, section);
  for (const file of (await readdir(dir)).sort()) {
    const content = await readFile(join(dir, file), "utf8");
    entries.push({
      id: `${section}/${file}`,
      section,
      title: content.match(/^# (.+)$/m)?.[1] ?? file,
      path: `${section}/${file}`,
      content,
    });
  }
}
entries.sort((a, b) => a.id.localeCompare(b.id));
const hash = createHash("sha256")
  .update(JSON.stringify({ versions, entries }))
  .update(await readFile(join(skill, "SKILL.md")))
  .digest("hex");
await writeFile(
  join(skill, "reference.json"),
  JSON.stringify({ revision: hash, versions, entries }),
);
console.log(
  `Bundled plugin development reference: ${entries.length} entries, revision ${hash.slice(0, 12)}`,
);
