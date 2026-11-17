import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { unzipSync, strFromU8 } from "fflate";
import { startKnowledgeUi } from "./ui-harness.mjs";

const h = await startKnowledgeUi(async ({ act }) => {
  await act("createLibrary", { area: "project", name: "写作验收" });
  await act("import", {
    title: "写作体验.md",
    content:
      "# 产品方案\n\n这是正文段落。\n\n## 验收标准\n\n- 保留资料\n- 核对来源\n\n最后一段。",
  });
});
const { page } = h;
const editor = page.locator(".bn-editor[contenteditable=true]");
const state = async () => (await h.snapshot()).view.data;
const screenshot = (name) =>
  page.screenshot({
    path: "artifacts/cue236/editor-" + name + ".png",
    animations: "disabled",
  });
const saved = () =>
  expect(page.locator(".knowledge-editor-toolbar [role=status]")).toHaveText(
    "已保存",
    { timeout: 10000 },
  );
try {
  await page.getByRole("row", { name: "写作体验.md", exact: true }).dblclick();
  await expect(editor).toBeVisible();
  await expect(page.getByLabel("标题", { exact: true })).toHaveValue("写作体验");
  await page.getByLabel("标题", { exact: true }).fill("写作体验 v1.2");
  await saved();
  assert.equal((await state()).selected.title, "写作体验 v1.2.md");
  await page.reload();
  await page.getByRole("row", { name: "写作体验 v1.2.md", exact: true }).dblclick();
  await expect(page.getByLabel("标题", { exact: true })).toHaveValue("写作体验 v1.2");
  await page.getByLabel("标题", { exact: true }).fill("写作体验");
  await saved();
  await page.getByRole("button", { name: "文档目录", exact: true }).click();
  if (!(await page.getByRole("navigation", { name: "文档目录" }).isVisible()))
    await page.getByRole("button", { name: "文档目录", exact: true }).click();
  await expect(
    page.getByRole("navigation", { name: "文档目录" }),
  ).toContainText("验收标准");
  await screenshot("page-light");
  await h.setTheme("dark");
  await screenshot("page-dark");
  await h.setTheme("light");
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/h2");
  await expect(page.getByRole("listbox", { name: "插入内容" })).toBeVisible();
  await screenshot("slash-menu");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("新增标题");
  await saved();
  assert.match((await state()).selected.content, /## 新增标题/);
  await expect(
    page.getByRole("navigation", { name: "文档目录" }),
  ).toContainText("新增标题");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("需要加粗的内容");
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await expect(
    page.getByRole("toolbar", { name: "文字格式", exact: true }),
  ).toBeVisible();
  await screenshot("format-toolbar");
  await page.getByRole("button", { name: "加粗", exact: true }).click();
  await saved();
  assert.match((await state()).selected.content, /\*\*需要加粗的内容\*\*/);
  await page.getByRole("button", { name: "编辑链接", exact: true }).click();
  await page
    .getByLabel("链接地址", { exact: true })
    .fill("https://example.com/guide");
  await page.getByRole("button", { name: "应用链接", exact: true }).click();
  await expect(
    editor.locator('a[href="https://example.com/guide"]'),
  ).toContainText("需要加粗");
  await saved();
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("撤销重做测试");
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(editor).not.toContainText("撤销重做测试");
  await page.getByRole("button", { name: "重做", exact: true }).click();
  await expect(editor).toContainText("撤销重做测试");
  await saved();
  const saves = h.saveCount();
  await editor.dispatchEvent("compositionstart", { data: "组合" });
  await page.keyboard.insertText("中文组合输入");
  await page.waitForTimeout(1200);
  assert.equal(h.saveCount(), saves, "Do not save partial IME composition");
  await editor.dispatchEvent("compositionend", { data: "中文组合输入" });
  await saved();
  assert.match((await state()).selected.content, /中文组合输入/);
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  const clipboard = await page.evaluateHandle(() => {
    const dt = new DataTransfer();
    dt.setData("text/plain", "## 粘贴的标题\n\n- 第一个项目\n- 第二个项目");
    return dt;
  });
  await editor.evaluate(
    (element, data) =>
      element.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: data,
        }),
      ),
    clipboard,
  );
  await clipboard.dispose();
  await expect(editor).toContainText("粘贴的标题");
  await saved();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  const imageClipboard = await page.evaluateHandle(() => {
    const bytes = Uint8Array.from(
      atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=",
      ),
      (char) => char.charCodeAt(0),
    );
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], "粘贴图片.png", { type: "image/png" }));
    return dt;
  });
  await editor.evaluate(
    (element, data) =>
      element.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: data,
        }),
      ),
    imageClipboard,
  );
  await imageClipboard.dispose();
  await expect(editor.locator('img[src^="blob:"]')).toBeVisible();
  await expect
    .poll(() =>
      editor.locator('img[src^="blob:"]').evaluate((el) => el.naturalWidth),
    )
    .toBe(1);
  await saved();
  assert(
    (await state()).selected.blocks.some(
      (block) =>
        block.type === "image" && block.props.url.startsWith("yomni-asset:"),
    ),
  );
  await screenshot("inline-image");
  await page
    .getByRole("button", { name: "Markdown 预览", exact: true })
    .click();
  await expect
    .poll(() =>
      page.locator(".knowledge-preview img").evaluate((el) => el.naturalWidth),
    )
    .toBe(1);
  await page.getByRole("button", { name: "关闭预览", exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "文档操作", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "导出 Markdown", exact: true })
    .click();
  const archive = await download;
  assert(archive.suggestedFilename().endsWith(".zip"));
  const exported = unzipSync(await readFile(await archive.path()));
  assert.match(
    strFromU8(exported["写作体验.md"]),
    /!\[.*\]\(assets\/.+\.png\)/,
  );
  assert.equal(
    Object.keys(exported).filter((name) => name.startsWith("assets/")).length,
    1,
  );
  await page.reload();
  await page.getByRole("row", { name: "写作体验.md", exact: true }).dblclick();
  await expect(editor.locator('img[src^="blob:"]')).toBeVisible();
  await expect
    .poll(() =>
      editor.locator('img[src^="blob:"]').evaluate((el) => el.naturalWidth),
    )
    .toBe(1);
  await page
    .getByRole("navigation", { name: "文档目录" })
    .getByRole("button", { name: "产品方案", exact: true })
    .click();
  const block = editor.locator('[data-content-type="paragraph"]').first();
  await block.hover();
  await page.getByRole("button", { name: "块菜单", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "复制块", exact: true }),
  ).toBeVisible();
  await screenshot("block-menu");
  const before = (await state()).selected.blocks.length;
  await page.getByRole("menuitem", { name: "复制块", exact: true }).click();
  await saved();
  assert.equal((await state()).selected.blocks.length, before + 1);
  const sequence = (await state()).selected.blocks;
  const source = sequence.find(
    (item) =>
      item.type === "paragraph" &&
      JSON.stringify(item.content).includes("这是正文段落"),
  );
  const target = sequence.find(
    (item) =>
      item.type === "heading" &&
      JSON.stringify(item.content).includes("验收标准"),
  );
  await editor
    .locator('[data-id="' + source.id + '"]')
    .first()
    .hover();
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  await page
    .locator(".yomni-editor-grip")
    .evaluate(
      (element, dataTransfer) =>
        element.dispatchEvent(
          new DragEvent("dragstart", {
            bubbles: true,
            cancelable: true,
            dataTransfer,
          }),
        ),
      transfer,
    );
  const destination = editor.locator('[data-id="' + target.id + '"]').first();
  const bounds = await destination.boundingBox();
  await destination.evaluate(
    (element, { dataTransfer, y }) => {
      const x = element.getBoundingClientRect().left + 30;
      for (const name of ["dragover", "drop"])
        element.dispatchEvent(
          new DragEvent(name, {
            bubbles: true,
            cancelable: true,
            dataTransfer,
            clientX: x,
            clientY: y,
          }),
        );
    },
    { dataTransfer: transfer, y: bounds.y + bounds.height - 1 },
  );
  await page
    .locator(".yomni-editor-grip")
    .evaluate(
      (element, dataTransfer) =>
        element.dispatchEvent(
          new DragEvent("dragend", { bubbles: true, dataTransfer }),
        ),
      transfer,
    );
  await transfer.dispose();
  await saved();
  await expect
    .poll(async () =>
      (await state()).selected.blocks.findIndex(
        (block) => block.id === source.id,
      ),
    )
    .not.toBe(sequence.findIndex((block) => block.id === source.id));
  assert.deepEqual(h.errors, []);
  console.log(
    "PASS: Yomni editor page/outline, slash commands, selection formatting/link, undo/redo, composition-safe save, Markdown paste, persisted image and block duplicate",
  );
} finally {
  await h.close();
}
