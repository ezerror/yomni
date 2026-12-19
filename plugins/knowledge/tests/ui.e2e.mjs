import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { startKnowledgeUi } from "./ui-harness.mjs";

const h = await startKnowledgeUi(),
  { page } = h;
const state = async () => (await h.snapshot()).view.data;
const actMenu = async (name) => {
  await page.getByRole("button", { name: "知识库操作", exact: true }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
};
const docMenu = async (name) => {
  await page.getByRole("button", { name: "文档操作", exact: true }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
};
const saved = () =>
  expect(page.getByRole("status").last()).toContainText("已保存", {
    timeout: 8000,
  });
const browserDocument = (name) =>
  page
    .locator(".yomni-library-file-entry[data-kind=document]")
    .filter({ hasText: name })
    .first();
try {
  await expect(
    page.getByRole("heading", { name: "创建你的第一个知识库", exact: true }),
  ).toBeVisible();
  await page
    .locator(".knowledge-empty-start")
    .getByRole("button", { name: "新建知识库", exact: true })
    .click();
  await page.getByLabel("知识库名称", { exact: true }).fill("项目资料");
  await page.getByLabel("知识库名称", { exact: true }).press("Enter");
  await expect(page.getByRole("treeitem", { name: /项目资料/ })).toBeVisible();
  await actMenu("新建文档");
  const editor = page.locator(".bn-editor[contenteditable=true]");
  await expect(editor).toBeVisible();
  await page.getByLabel("标题", { exact: true }).fill("项目验收.md");
  await editor.click();
  await page.keyboard.insertText("项目验收暗号是风铃。");
  await saved();
  assert.match((await state()).selected.content, /风铃/);
  await page.getByRole("button", { name: "插入块", exact: true }).click();
  await page.getByRole("menuitem", { name: "网页摘录", exact: true }).click();
  await page.getByLabel("摘录标题").fill("部署资料");
  await page.getByLabel("来源网址").fill("https://example.com/release");
  await page.locator(".knowledge-excerpt-content").click();
  await page.keyboard.insertText("检索暗号是星河。");
  await saved();
  assert(
    (await state()).selected.blocks.some(
      (block) => block.type === "webExcerpt",
    ),
  );
  const download = page.waitForEvent("download");
  await docMenu("导出 JSON");
  const exported = JSON.parse(
    await readFile(await (await download).path(), "utf8"),
  );
  assert(exported.blocks.some((block) => block.type === "webExcerpt"));
  console.log(
    "PASS: empty/create library, authoring, custom blocks, autosave and JSON export",
  );

  h.saveDelay(500);
  const inFlight = page.waitForRequest(
    (request) =>
      request.url().endsWith("/action") &&
      JSON.parse(request.postData()).id === "save",
  );
  await page.getByLabel("标题", { exact: true }).fill("第一次.md");
  await inFlight;
  await page.getByLabel("标题", { exact: true }).fill("连续输入.md");
  await saved();
  await expect
    .poll(async () => (await state()).selected.title)
    .toBe("连续输入.md");
  h.saveDelay(0);
  h.failSave(true);
  await page.getByLabel("标题", { exact: true }).fill("项目验收.md");
  await expect(page.getByRole("alert")).toContainText("草稿已保留");
  h.failSave(false);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await saved();
  await page.getByRole("button", { name: "返回文件", exact: true }).click();
  await page.reload();
  await browserDocument("项目验收.md").dblclick();
  await expect(page.getByLabel("来源网址")).toHaveValue(
    "https://example.com/release",
  );
  console.log(
    "PASS: in-flight edits, failed-save retry and reload preserve actual document content",
  );

  await page.getByRole("button", { name: "返回文件", exact: true }).click();
  await page.getByRole("button", { name: "新建", exact: true }).click();
  await page.getByRole("menuitem", { name: "新建文件夹", exact: true }).click();
  await page.getByLabel("文件夹名称", { exact: true }).fill("入职指南");
  await page.getByLabel("文件夹名称", { exact: true }).press("Enter");
  await expect(
    page.getByRole("dialog", { name: "新建文件夹", exact: true }),
  ).toBeHidden();
  const folder = (await state()).folders[0];
  await page
    .locator(".yomni-library-file-entry[data-kind=folder]")
    .first()
    .dblclick();
  await page.getByRole("button", { name: "新建", exact: true }).click();
  await page.getByRole("menuitem", { name: "新建文件夹", exact: true }).click();
  await page.getByLabel("文件夹名称", { exact: true }).fill("第一周");
  await page.getByLabel("文件夹名称", { exact: true }).press("Enter");
  await expect(
    page.getByRole("dialog", { name: "新建文件夹", exact: true }),
  ).toBeHidden();
  assert.equal(
    (await state()).folders.find((item) => item.name === "第一周").parentId,
    folder.id,
  );
  await page
    .locator(".yomni-library-file-entry[data-kind=folder]")
    .first()
    .dblclick();
  await expect(
    page.getByRole("button", { name: "上传", exact: true }),
  ).toBeEnabled();
  await page.getByLabel("上传文件", { exact: true }).setInputFiles({
    name: "欢迎.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# 欢迎\n\n新同事资料，暗号是青檐。"),
  });
  await expect(browserDocument("欢迎.md")).toBeVisible();
  assert.equal(
    (await state()).documents.find((doc) => doc.title === "欢迎.md").folderId,
    (await state()).folderId,
  );
  await page.getByRole("treeitem", { name: /项目资料/ }).click();
  await page
    .locator(".yomni-library-file-entry[data-kind=document]")
    .first()
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "移动到…", exact: true }).click();
  await page.getByRole("combobox", { name: "目标文件夹" }).click();
  await page.getByRole("option", { name: "入职指南", exact: true }).click();
  await page
    .getByRole("dialog", { name: "移动文档" })
    .getByRole("button", { name: "移动", exact: true })
    .click();
  await expect(
    page.locator(".yomni-library-file-entry[data-kind=document]"),
  ).toHaveCount(0);
  await page.getByRole("treeitem", { name: /入职指南/ }).click();
  await expect(browserDocument("项目验收.md")).toBeVisible();
  await page
    .locator(".yomni-library-file-entry[data-kind=document]")
    .first()
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "重命名 F2", exact: true }).click();
  await page.getByLabel("文档名称", { exact: true }).fill("重命名文档.md");
  await page.getByLabel("文档名称", { exact: true }).press("Enter");
  await expect(browserDocument("重命名文档.md")).toBeVisible();
  console.log(
    "PASS: nested folder creation, file upload, explicit move destination and rename through public dialogs",
  );

  await page.getByRole("button", { name: "检索设置", exact: true }).click();
  await page.getByRole("combobox", { name: "检索模式" }).click();
  await page
    .getByRole("option", { name: "Example / vector", exact: true })
    .click();
  await expect.poll(async () => (await state()).vector.status).toBe("ready");
  await page.getByRole("button", { name: "完成", exact: true }).click();
  await expect(page.getByLabel("搜索知识库", { exact: true })).toBeEnabled();
  await page.getByLabel("搜索知识库", { exact: true }).fill("星河");
  await page.getByLabel("搜索知识库", { exact: true }).press("Enter");
  await expect(page.locator(".knowledge-search-result").first()).toBeVisible();
  await page
    .locator(".knowledge-search-result")
    .filter({ hasText: "星河" })
    .first()
    .click();
  await expect(page.locator(".knowledge-excerpt-content")).toContainText(
    "星河",
  );
  console.log(
    "PASS: semantic indexing, search and locating a source block inside a nested folder",
  );

  await page.getByRole("button", { name: "返回文件", exact: true }).click();
  await page.getByRole("treeitem", { name: /项目资料/ }).click();
  await page.getByRole("treeitem", { name: /入职指南/ }).click();
  const source = (await state()).documents.find(
    (doc) => doc.title === "重命名文档.md",
  );
  const drag = await page.evaluateHandle(
    (item) => {
      const dt = new DataTransfer();
      dt.setData("application/x-yomni-knowledge", JSON.stringify(item));
      return dt;
    },
    {
      kind: "document",
      libraryId: (await state()).libraryId,
      id: source.id,
      version: source.version,
    },
  );
  await page
    .locator(".yomni-library-file-entry[data-kind=document]")
    .first()
    .dispatchEvent("dragstart", { dataTransfer: drag });
  await page
    .getByRole("treeitem", { name: /项目资料/ })
    .dispatchEvent("dragover", { dataTransfer: drag });
  await page
    .getByRole("treeitem", { name: /项目资料/ })
    .dispatchEvent("drop", { dataTransfer: drag });
  await expect
    .poll(
      async () =>
        (await state()).documents.find((doc) => doc.id === source.id)
          .folderId ?? "",
    )
    .toBe("");
  await drag.dispose();
  await page.getByRole("treeitem", { name: /项目资料/ }).click();
  const files = await page.evaluateHandle(() => {
    const dt = new DataTransfer();
    dt.items.add(
      new File(["拖放上传的原始正文。"], "拖放资料.txt", {
        type: "text/plain",
      }),
    );
    return dt;
  });
  await expect(
    page.getByRole("button", { name: "上传", exact: true }),
  ).toBeEnabled();
  await page
    .locator(".knowledge-browser")
    .dispatchEvent("dragover", { dataTransfer: files });
  await page
    .locator(".knowledge-browser")
    .dispatchEvent("drop", { dataTransfer: files });
  await expect(browserDocument("拖放资料.txt")).toBeVisible();
  await files.dispose();
  await browserDocument("拖放资料.txt").dblclick();
  await docMenu("预览原文件");
  await expect(
    page.getByRole("dialog", { name: "原文件文字预览", exact: true }),
  ).toContainText("拖放上传的原始正文。");
  await page
    .getByRole("dialog", { name: "原文件文字预览", exact: true })
    .getByRole("button", { name: "关闭", exact: true })
    .last()
    .click();
  const originalDownload = page.waitForEvent("download");
  await docMenu("下载原文件");
  assert.equal(
    await readFile(await (await originalDownload).path(), "utf8"),
    "拖放上传的原始正文。",
  );
  console.log(
    "PASS: drag a document onto a tree directory, drop a native file, preview and download its original",
  );
  await page.getByRole("tab", { name: "共享", exact: true }).click();
  await page
    .locator(".knowledge-empty-start")
    .getByRole("button", { name: "新建知识库", exact: true })
    .click();
  await page.getByLabel("知识库名称", { exact: true }).fill("共享规范");
  await page.getByLabel("知识库名称", { exact: true }).press("Enter");
  await actMenu("新建文档");
  await expect(editor).toBeVisible();
  await page.getByLabel("标题", { exact: true }).fill("共享规范.md");
  await editor.click();
  await page.keyboard.insertText("跨项目共享暗号：月桂。");
  await saved();
  await page.getByRole("tab", { name: "项目", exact: true }).click();
  await expect(page.getByLabel("搜索知识库", { exact: true })).toBeEnabled();
  await page.getByLabel("搜索知识库", { exact: true }).fill("月桂");
  await page.getByLabel("搜索知识库", { exact: true }).press("Enter");
  await expect(
    page.locator(".knowledge-search-result").filter({ hasText: "共享规范.md" }),
  ).toBeVisible();
  await page
    .locator(".knowledge-search-result")
    .filter({ hasText: "月桂" })
    .first()
    .click();
  await expect(page.getByLabel("标题", { exact: true })).toHaveValue(
    "共享规范",
  );
  await expect(
    page.getByRole("tab", { name: "共享", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  console.log(
    "PASS: project/shared are separate partitions and search opens the correct shared library",
  );

  await docMenu("删除");
  await page
    .getByRole("dialog", { name: "删除文档", exact: true })
    .getByRole("button", { name: "删除", exact: true })
    .click();
  await expect(
    page.locator(".yomni-library-file-entry[data-kind=document]"),
  ).toHaveCount(0);
  await actMenu("删除知识库");
  await page
    .getByRole("dialog", { name: "删除知识库", exact: true })
    .getByRole("button", { name: "删除", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "创建共享知识库", exact: true }),
  ).toBeVisible();
  assert.deepEqual(h.errors, []);
  console.log(
    "PASS: document/library deletion returns to a correct empty state",
  );
} finally {
  await h.close();
}
