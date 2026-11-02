import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
// Compile only the real preview component in memory; no plugin/package build runs.
const result = await build({
  stdin: {
    contents: `import React from "react";
      import { renderToStaticMarkup } from "react-dom/server";
      import { NotebookPreview } from "./ui/RichTextPreview";
      export const render = content => renderToStaticMarkup(React.createElement(NotebookPreview, { content }));`,
    resolveDir: fileURLToPath(new URL("..", import.meta.url)),
    loader: "tsx",
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  write: false,
  logLevel: "silent",
});
const target = { exports: {} };
new Function("require", "module", "exports", result.outputFiles[0].text)(
  require,
  target,
  target.exports,
);

test("Notebook preview renders cells after 500 and outputs after 30 without truncation", () => {
  const cells = Array.from({ length: 501 }, (_, index) => ({
    cell_type: "code",
    source: `cell-${index}`,
    outputs:
      index === 0
        ? Array.from({ length: 40 }, (_, output) => ({
            text: `output-${output}`,
          }))
        : [],
  }));
  const html = target.exports.render(JSON.stringify({ cells }));
  assert.equal(html.match(/<section>/g)?.length, 501);
  assert.match(html, /<code>cell-500<\/code>/);
  assert.equal(html.match(/<pre>output-/g)?.length, 40);
  assert.match(html, /<pre>output-39<\/pre>/);
  assert.doesNotMatch(html, /仅显示前/);
});
