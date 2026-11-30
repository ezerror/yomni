import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { markMarkdownSource } from "../ui/editor/markdown-source-selection.ts";

function marked(source) {
  return renderToStaticMarkup(
    React.createElement(Markdown, {
      children: source,
      remarkPlugins: [remarkGfm],
      rehypePlugins: [rehypeHighlight, [markMarkdownSource, source]],
    }),
  );
}

test("rendered Markdown text keeps the source offsets of the selected occurrence", () => {
  const source = "**Ada** &amp; Ada\n\n| Ada |\n| --- |\n| Ada |\n";
  const html = marked(source);
  const cell = source.lastIndexOf("Ada");
  assert.match(
    html,
    /<strong><span data-file-source-range="2:5">Ada<\/span><\/strong>/,
  );
  assert.ok(
    html.includes(
      `<td><span data-file-source-range="${cell}:${cell + 3}">Ada</span></td>`,
    ),
  );
  assert.match(html, /data-file-source-range="7:17"> &amp; Ada/);
});

test("highlighted code maps to its body rather than the surrounding fence", () => {
  const source = "before\n\n```js\nconst x = 42;\n```\n";
  const start = source.indexOf("const");
  const end = source.lastIndexOf("```");
  assert.match(
    marked(source),
    new RegExp(`<code [^>]*data-file-source-range="${start}:${end}"`),
  );
});
