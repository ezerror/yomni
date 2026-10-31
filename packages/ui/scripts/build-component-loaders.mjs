import ts from "typescript";
import { readFile, writeFile } from "node:fs/promises";

// Derive public component ownership from the existing barrel, never a second roster.
const root = new URL("../dist/", import.meta.url);
const source = ts.createSourceFile(
  "index.js",
  await readFile(new URL("index.js", root), "utf8"),
  ts.ScriptTarget.Latest,
  true,
);
const entries = {},
  modules = new Set();
for (const row of source.statements) {
  if (!ts.isExportDeclaration(row) || !row.moduleSpecifier) continue;
  const path = row.moduleSpecifier.text;
  const names =
    row.exportClause && ts.isNamedExports(row.exportClause)
      ? row.exportClause.elements.map((item) => [
          item.name.text,
          (item.propertyName ?? item.name).text,
        ])
      : Object.keys(await import(new URL(path, root)))
          .filter((name) => name !== "default")
          .map((name) => [name, name]);
  modules.add(path);
  for (const [name, exported] of names) entries[name] = { path, exported };
}
await writeFile(
  new URL("component-loaders.js", root),
  `// Generated from the public index; modules load only when requested.
const entries = ${JSON.stringify(entries)};
const loaders = {${[...modules].map((path) => `${JSON.stringify(path)}: () => import(${JSON.stringify(path)})`).join(",\n")}};
export async function loadUiComponents(names) {
  for (const name of names) if (!Object.hasOwn(entries, name)) throw new Error("Unknown public UI export: " + name);
  const paths = [...new Set(names.map((name) => entries[name].path))];
  const loaded = Object.fromEntries(await Promise.all(paths.map(async (path) => [path, await loaders[path]()] )));
  return Object.fromEntries(names.map((name) => [name, loaded[entries[name].path][entries[name].exported]]));
}
`,
);
await writeFile(
  new URL("component-loaders.d.ts", root),
  `/** Load named public UI exports without evaluating the full barrel. */
export declare function loadUiComponents(names: readonly string[]): Promise<Partial<typeof import("./index.js")>>;
`,
);
