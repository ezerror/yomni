// Mechanical JSX migration: native hover titles become the shared component.
import ts from "../modera-app/node_modules/typescript/lib/typescript.js";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
const roots = [
  "modera-ui/src",
  "modera-app/core/apps/desktop/src/renderer/src",
  "modera-plugins/plugins",
];
let count = 0;
function walk(dir) {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    if (["dist", "node_modules"].includes(item.name)) continue;
    const path = join(dir, item.name);
    if (item.isDirectory()) walk(path);
    else if (path.endsWith(".tsx")) migrate(path);
  }
}
function migrate(path) {
  if (path.endsWith("tooltip.tsx")) return;
  const source = readFileSync(path, "utf8"),
    file = ts.createSourceFile(
      path,
      source,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    ),
    edits = [];
  function visit(node) {
    if (ts.isJsxElement(node)) {
      const opening = node.openingElement,
        tag = opening.tagName.getText(file);
      if (["button", "a", "summary", "span", "div", "strong", "header", "small", "li"].includes(tag)) {
        const attr = opening.attributes.properties.find(
          (p) => ts.isJsxAttribute(p) && p.name.getText(file) === "title",
        );
        if (attr?.initializer) {
          const content = attr.initializer.getText(file);
          edits.push(
            {
              start: node.getStart(file),
              end: node.getStart(file),
              text: `<Tooltip content=${content}>`,
            },
            { start: node.end, end: node.end, text: "</Tooltip>" },
            { start: attr.getStart(file), end: attr.end, text: "" },
          );
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  if (!edits.length) return;
  let result = source;
  for (const edit of edits.sort((a, b) => b.start - a.start))
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  if (!/import\s*\{[^}]*\bTooltip\b[^}]*\}\s*from/s.test(source))
    result =
      `import { Tooltip } from ${JSON.stringify(path.startsWith("modera-ui") ? "./tooltip.js" : "@modera/ui")};\n` +
      result;
  writeFileSync(path, result);
  console.log(relative(".", path));
  count += edits.length / 3;
}
roots.forEach(walk);
console.log(`Migrated ${count} native tooltip titles.`);
// Preserve keyed list identity at the new outer element.
function fixKeys(dir) {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    if (["dist", "node_modules"].includes(item.name)) continue;
    const path = join(dir, item.name);
    if (item.isDirectory()) {
      fixKeys(path);
      continue;
    }
    if (!path.endsWith(".tsx")) continue;
    const source = readFileSync(path, "utf8"),
      file = ts.createSourceFile(
        path,
        source,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX,
      ),
      edits = [];
    function visit(node) {
      if (
        ts.isJsxElement(node) &&
        node.openingElement.tagName.getText(file) === "Tooltip" &&
        !node.openingElement.attributes.properties.some(
          (p) => ts.isJsxAttribute(p) && p.name.getText(file) === "key",
        )
      ) {
        const child = node.children.find(ts.isJsxElement);
        const key = child?.openingElement.attributes.properties.find(
          (p) => ts.isJsxAttribute(p) && p.name.getText(file) === "key",
        );
        if (key) {
          edits.push(
            {
              start: node.openingElement.tagName.end,
              end: node.openingElement.tagName.end,
              text: " " + key.getText(file),
            },
            { start: key.getStart(file), end: key.end, text: "" },
          );
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
    if (edits.length) {
      let result = source;
      for (const edit of edits.sort((a, b) => b.start - a.start))
        result =
          result.slice(0, edit.start) + edit.text + result.slice(edit.end);
      writeFileSync(path, result);
    }
  }
}
roots.forEach(fixKeys);
