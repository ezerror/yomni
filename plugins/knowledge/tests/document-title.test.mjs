import test from "node:test";
import assert from "node:assert/strict";
import { documentTitle, documentFilename } from "../ui/document-title.ts";

test("document titles hide known file formats while retaining title punctuation", () => {
  assert.equal(documentTitle("产品名称.md"), "产品名称");
  assert.equal(documentTitle("产品方案.PDF"), "产品方案");
  assert.equal(documentTitle("方案.v1.2.docx"), "方案.v1.2");
  for (const title of ["版本 v1.2", "未命名文档", ".md", "产品.md 说明"])
    assert.equal(documentTitle(title), title);
});

test("editing a document title retains its format within the stored name limit", () => {
  assert.equal(documentFilename("新标题", "旧标题.md"), "新标题.md");
  assert.equal(documentFilename("新标题.md", "旧标题.md"), "新标题.md");
  assert.equal(
    documentFilename("新标题 v1.2", "旧标题.PDF"),
    "新标题 v1.2.PDF",
  );
  assert.equal(documentFilename("新标题 v1.2", "普通文档"), "新标题 v1.2");
  assert.equal(documentFilename("  ", "旧标题.md"), "Untitled document.md");
  assert.equal(
    documentFilename("  ", "旧标题.md", "未命名文档"),
    "未命名文档.md",
  );
  const longName = documentFilename("字".repeat(160), "旧标题.markdown");
  assert.equal(longName.length, 160);
  assert(longName.endsWith(".markdown"));
});
