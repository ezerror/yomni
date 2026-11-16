import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { KnowledgeStore } from "../src/store.ts";
import { searchKnowledge } from "../src/search.ts";

test("authored documents survive restart and stay isolated by project", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-knowledge-"));
  try {
    const store = new KnowledgeStore(root);
    const created = await store.create("project-a", "验收标准", "# 发布\n\n青檐计划的验收代号是风铃。\n");
    assert.equal(created.version, 1);
    assert.equal((await store.list("project-b")).length, 0);
    const reloaded = new KnowledgeStore(root);
    assert.equal((await reloaded.get("project-a", created.id))?.content, created.content);
    const saved = await reloaded.save("project-a", created.id, 1, "验收标准", "# 发布\n\n验收代号改为星河。\n");
    assert.equal(saved.version, 2);
    await assert.rejects(() => store.save("project-a", created.id, 1, "旧版本", "不能覆盖"), /其他位置修改/);
    await assert.rejects(() => store.remove("project-b", created.id, 2), /不存在/);
    await reloaded.remove("project-a", created.id, 2);
    assert.equal((await new KnowledgeStore(root).list("project-a")).length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Chinese retrieval returns a bounded excerpt and source line", async () => {
  const documents = [
    { id: "a", project: "p", title: "验收标准", content: "# 背景\n无关内容。\n\n## 发布要求\n青檐计划的验收代号是风铃。", version: 1, createdAt: "2026-01-01", updatedAt: "2026-01-01" },
    { id: "b", project: "p", title: "周报", content: "本周完成了导航栏调整。", version: 1, createdAt: "2026-01-01", updatedAt: "2026-01-01" },
  ];
  const matches = searchKnowledge(documents, "验收代号", 2);
  assert.equal(matches[0]?.documentId, "a");
  assert.equal(matches[0]?.line, 4);
  assert.match(matches[0]?.excerpt ?? "", /风铃/);
  assert.deepEqual(searchKnowledge(documents, "不存在的术语"), []);
  assert.equal(searchKnowledge([{ ...documents[0], content: "项目API配置在这里。" }], "API")[0]?.documentId, "a");
});

import { blocksToMarkdown, validateBlocks } from "../src/blocks.ts";

test("blocks survive restart, derive searchable text on the server, and retain custom data", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-knowledge-blocks-"));
  try {
    const store = new KnowledgeStore(root);
    const created = await store.create("project", "块文档");
    const blocks = [
      { id: "heading", type: "heading", props: { level: 2 }, content: [{ type: "text", text: "发布规范", styles: {} }] },
      { id: "excerpt", type: "webExcerpt", props: { title: "部署资料", url: "https://example.com" }, content: [{ type: "text", text: "验收暗号是星河。", styles: { bold: true } }], children: [
        { id: "nested", type: "paragraph", content: [{ type: "text", text: "嵌套说明", styles: {} }] },
      ] },
      { id: "reference", type: "documentReference", props: { documentId: "other", title: "部署说明" } },
      { id: "future", type: "futureDiagram", props: { source: { nodes: [{ x: 1, y: 2 }] }, caption: "流程图" } },
    ];
    const saved = await store.save("project", created.id, 1, "块文档", "伪造的检索文本", blocks);
    assert.equal(saved.blockFormatVersion, 1);
    assert.equal(saved.content, blocksToMarkdown(blocks));
    assert(!saved.content.includes("伪造"));
    const reopened = (await new KnowledgeStore(root).get("project", created.id));
    assert.deepEqual(reopened.blocks, blocks);
    const found = searchKnowledge([reopened], "验收暗号");
    assert.equal(found[0].blockId, "excerpt");
    assert.match(found[0].excerpt, /星河/);
    assert.equal(found[0].line, 3);
    await assert.rejects(() => store.save("project", created.id, 1, "旧版本", "", blocks), /其他位置修改/);
    await assert.rejects(() => store.save("project", created.id, 2, "重复块", "", [blocks[0], blocks[0]]), /重复/);
    assert.deepEqual((await new KnowledgeStore(root).get("project", created.id)).blocks, blocks);
    const imported = await store.create("other", "导入备份", "", blocks);
    assert.deepEqual(imported.blocks, blocks);
    assert.equal(imported.content, saved.content);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("block exports include tables, nested content, links, code and custom sources", () => {
  const blocks = [
    { id: "a", type: "table", content: { type: "tableContent", rows: [
      { cells: [[{ type: "text", text: "列名" }], [{ type: "text", text: "值" }]] },
      { cells: [{ type: "tableCell", content: [{ type: "text", text: "包含|竖线" }] }, [{ type: "link", href: "https://example.com", content: [{ text: "来源" }] }]] },
    ] } },
    { id: "b", type: "codeBlock", props: { language: "js" }, content: "const fence = '```';" },
    { id: "c", type: "checkListItem", props: { checked: true }, content: [{ text: "已核对" }], children: [
      { id: "d", type: "paragraph", content: [{ text: "子块" }] },
    ] },
  ];
  const markdown = blocksToMarkdown(blocks);
  assert.match(markdown, /包含\\\|竖线/);
  assert.match(markdown, /\[来源\]\(https:\/\/example.com\)/);
  assert.match(markdown, /````js/);
  assert.match(markdown, /- \[x\] 已核对/);
  assert.match(markdown, /子块/);
  assert.throws(() => validateBlocks([]), /无效/);
  assert.throws(() => validateBlocks([{ id: "bad", type: "paragraph", children: "invalid" }]), /子块/);
});
