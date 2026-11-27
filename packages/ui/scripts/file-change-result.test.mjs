import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentToolOutput } from "../dist/agent-tool-results.js";
import { PierreFileIcon } from "../dist/pierre-file-icon.js";
import { ToolExecution } from "../dist/tool-execution.js";

const render = (name, value, kind = "edit") => renderToStaticMarkup(
  createElement(AgentToolOutput, { name, kind, value }),
);

test("create and replace results use the shared diff without diagnostic fields", () => {
  for (const [name, before] of [["filesystem_create", ""], ["filesystem_replace_edit", "original"]]) {
    const html = render(name, { status: "applied", path: "example.txt", before, after: "updated", startLine: 12, beforeHash: "private-hash" });
    assert.match(html, /yomni-agent-diff/);
    assert.match(html, /updated/);
    assert.match(html, />12</);
    assert.match(html, /data-file-change-index="0"/);
    assert.match(html, /data-diff-cell="right:12"/);
    assert.doesNotMatch(html, /private-hash|yomni-result-json|仅预览/);
  }
});

test("copy and cut show each changed file once, including excerpt notices", () => {
  const target = { path: "target.txt", before: "", after: "copied", startLine: 20, reviewIsExcerpt: true };
  const source = { path: "source.txt", before: "copied\nkept", after: "kept" };
  for (const changes of [[target], [target, source]]) {
    const html = render("filesystem_copy", { status: "applied", ...target, changes });
    assert.equal((html.match(/class="yomni-agent-diff"/g) ?? []).length, changes.length);
    assert.equal((html.match(/target.txt/g) ?? []).length, 1);
    assert.match(html, /差异仅展示节选/);
    if (changes.length === 2) assert.match(html, /source.txt/);
  }
});

test("preview keeps the unapplied notice and supports normalized file arrays", () => {
  const html = render("filesystem_copy", { status: "preview", files: [{ before: "old", after: "new" }] });
  assert.match(html, /仅预览/);
  assert.match(html, /yomni-agent-diff/);
});

test("unknown edit output keeps JSON fallback and file reads keep their layout", () => {
  assert.match(render("custom_edit", { status: "done" }), /yomni-result-json/);
  assert.match(render("custom_edit", { before: null, after: "new" }), /yomni-result-json/);
  const read = render("filesystem_read", { path: "read.txt", content: "body", startLine: 1 }, "file");
  assert.match(read, /yomni-filesystem-source/);
  assert.doesNotMatch(read, /yomni-agent-diff/);
});

test("tool targets and change previews share the file manager icon", () => {
  for (const path of ["room-walkthrough.html", "notes.txt", "help.md"]) {
    const icon = renderToStaticMarkup(createElement(PierreFileIcon, { path }));
    const header = renderToStaticMarkup(createElement(ToolExecution, { name: "filesystem_create", kind: "edit", title: "创建文件", target: path, state: "done" }));
    const diff = render("filesystem_create", { status: "applied", path, before: "", after: "content" });
    assert.ok(header.includes(icon), `${path}: tool target icon`);
    assert.ok(diff.includes(icon), `${path}: file change icon`);
  }
});
