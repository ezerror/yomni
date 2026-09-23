import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import {
  UiProvider,
  Button,
  TextField,
  Select,
  SegmentedControl,
  Dialog,
} from "../dist/index.js";
import { SourceList, LogView, ApprovalCard } from "../dist/agent.js";
import { catalog } from "../dist/catalog.js";

assert.equal(
  new Set(catalog.map((c) => c.id)).size,
  catalog.length,
  "catalog ids must be unique",
);
for (const entry of catalog) {
  assert.ok(
    entry.props.length && entry.states.length && entry.use && entry.avoid,
    entry.id,
  );
}
for (const file of await readdir("src"))
  if (/\.tsx?$/.test(file)) {
    const source = await readFile(`src/${file}`, "utf8");
    assert.ok(
      !/from\s+['"](?:electron|@modera\/(?:contracts|plugin-sdk|desktop)|.*modera-app)/.test(
        source,
      ),
      `host dependency: ${file}`,
    );
  }
const props = {
  label: "Shell",
  value: "one",
  onValueChange: () => {},
  options: [
    { value: "one", label: "One" },
    { value: "two", label: "Two" },
  ],
};
const html = renderToString(
  createElement(
    UiProvider,
    null,
    createElement(Button, null, "Continue"),
    createElement(TextField, { label: "Name", error: "Required" }),
    createElement(Select, props),
    createElement(SegmentedControl, props),
    createElement(Dialog, {
      title: "Title",
      description: "Purpose",
      trigger: createElement(Button, null, "Open"),
      children: "Details",
    }),
    createElement(SourceList, {
      items: [
        { id: "safe", title: "Safe", url: "https://example.com" },
        { id: "unsafe", title: "Unsafe", url: "javascript:alert(1)" },
      ],
    }),
    createElement(LogView, { text: "first\nsecond\nthird", maxLines: 2 }),
    createElement(ApprovalCard, {
      title: "Approval",
      description: "Host decision",
      state: "pending",
      onDecision: () => {},
    }),
  ),
);
assert.ok(html.includes("https://example.com"));
assert.ok(!html.includes('href="javascript:'));
assert.ok(!html.includes("first\nsecond"));
assert.ok(html.includes("second\nthird"));
assert.ok(html.includes('aria-invalid="true"'));
assert.ok(html.includes("Required"));
assert.ok((await readFile("dist/styles.css", "utf8")).includes("@import"));
console.log(
  `PASS: ${catalog.length} catalog entries, architecture boundary, SSR render, safe URLs, log truncation and form semantics.`,
);
