import { readFile, writeFile, mkdir, readdir, unlink } from "node:fs/promises";
import { dirname, join, relative, resolve, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import ts from "typescript";
import { pluginSurfaceStyles } from "@yomni/ui/plugin-surface";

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
// One build owns the versioned API/position map and the portable example source maps.
// Runtime resources remain usable after the package is relocated away from this checkout.
const positionSource = program.getSourceFile(
  join(packages, "contracts/src/plugin-ui.ts"),
);
let positions;
const findPositions = (node) => {
  if (
    ts.isVariableDeclaration(node) &&
    node.name.getText() === "PLUGIN_UI_POSITIONS"
  ) {
    let value = node.initializer;
    while (
      value &&
      !ts.isArrayLiteralExpression(value) &&
      "expression" in value
    )
      value = value.expression;
    if (value && ts.isArrayLiteralExpression(value))
      positions = value.elements.map((item) => {
        if (!ts.isStringLiteral(item))
          throw new Error("UI position must be a literal");
        return item.text;
      });
  }
  ts.forEachChild(node, findPositions);
};
if (!positionSource) throw new Error("Public UI contract missing");
findPositions(positionSource);
if (!positions?.length) throw new Error("Public UI position map missing");
const apiMap = [
  "# Generated API and UI position map",
  "",
  "Generated from this build's public package exports and PLUGIN_UI_POSITIONS. Do not hand-edit. Read quick-reference.md for task choices; use live services/events/slots/kinds/commands/permissions for availability, payload requirements and authority. A listed import is a public path, not a permission grant.",
  "",
  "## Build versions",
  ...Object.entries(versions).map(([name, version]) => `- ${name}: ${version}`),
  "",
  "## Public import paths",
  "",
  "| Import | Export conditions | Exact declaration |",
  "| --- | --- | --- |",
  ...entries.flatMap((entry) =>
    (entry.conditions ?? []).map(
      (value) =>
        `| \`${value.path}\` | ${value.conditions.join(" → ") || "default"} | [${entry.id}](../${entry.path}) |`,
    ),
  ),
  "",
  "The SDK root has browser and backend conditions. Use the browser condition for HTML panels. An api file without public imports is a type dependency, not an importable npm subpath. These installed declarations, rather than another checkout, are the version-matched reference.",
  "",
  "## Portable UI positions",
  "",
  "| Position / version-1 kind | Required discovery |",
  "| --- | --- |",
  ...positions.map(
    (position) =>
      `| \`${position}\` | Read ui-slots.md and the current kind/slot/descriptor. |`,
  ),
  "",
  "This table covers the portable UI position contract. Ordinary plugins can additionally publish concrete slots and kinds; query the live directory for them. An extensions entry alone does not register UI. A position's presence does not grant host rendering or native capabilities.",
  "",
].join("\n");
await writeFile(join(skill, "guides/api-map.md"), apiMap);
const completeExamples = new Map();
for (const runtime of ["frontend", "node"]) {
  const name = `project-panel-${runtime}`;
  const directory = join(skill, "examples", name);
  await writeFile(join(directory, "ui/yomni-ui.css"), pluginSurfaceStyles);
  const sources = {};
  const collectSources = async (prefix = "") => {
    for (const entry of (
      await readdir(join(directory, prefix), { withFileTypes: true })
    ).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink())
        throw new Error("Example resources cannot contain links");
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await collectSources(path);
      else if (entry.isFile())
        sources[path] = await readFile(join(directory, path), "utf8");
      else throw new Error("Unsupported example resource");
    }
  };
  await collectSources();
  await writeFile(
    join(skill, "examples", `${name}.json`),
    JSON.stringify(sources, null, 2) + "\n",
  );
  completeExamples.set(`examples/${name}.json`, {
    format: "source-map",
    runtime,
    files: Object.keys(sources),
  });
}
for (const section of ["guides", "examples"]) {
  const collectResources = async (prefix) => {
    for (const entry of (
      await readdir(join(skill, prefix), { withFileTypes: true })
    ).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink())
        throw new Error("Development resources cannot contain links");
      const path = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        await collectResources(path);
        continue;
      }
      if (!entry.isFile()) throw new Error("Unsupported development resource");
      const content = await readFile(join(skill, path), "utf8");
      entries.push({
        id: path,
        section,
        title:
          content.match(/^# (.+)$/m)?.[1] ?? path.slice(section.length + 1),
        path,
        content,
        ...completeExamples.get(path),
      });
    }
  };
  await collectResources(section);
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
