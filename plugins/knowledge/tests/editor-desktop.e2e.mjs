import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { startDesktop } from "./desktop-harness.mjs";

const h = await startDesktop();
const { page } = h;
const editor = page.locator(
  ".knowledge-workbench .bn-editor[contenteditable=true]",
);
const saved = () =>
  expect(page.locator(".knowledge-editor-toolbar [role=status]")).toHaveText(
    "已保存",
    { timeout: 10000 },
  );
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
try {
  await h.open();
  await h.act("createLibrary", { area: "project", name: "产品文档" });
  await h.act("import", {
    title: "编辑器验收.md",
    content:
      "# 产品方案\n\n这是一篇持续更新的产品文档。\n\n## 交互设计\n\n- 输入 / 插入内容\n- 选中文字设置格式\n\n## 验收标准\n\n支持中文、Markdown 和图片粘贴。",
  });
  await page
    .getByRole("row", { name: "编辑器验收.md", exact: true })
    .dblclick();
  await expect(editor).toBeVisible();
  await page.getByRole("button", { name: "文档目录", exact: true }).click();
  if (
    !(await page
      .getByRole("navigation", { name: "文档目录", exact: true })
      .isVisible())
  )
    await page.getByRole("button", { name: "文档目录", exact: true }).click();
  await h.setTheme("light");
  await h.capture("editor-light");
  await h.setTheme("dark");
  await h.capture("editor-dark");
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/h2");
  await expect(page.getByRole("listbox", { name: "插入内容" })).toBeVisible();
  await h.capture("editor-slash");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("新增小节");
  await saved();
  await expect(
    page.getByRole("navigation", { name: "文档目录" }),
  ).toContainText("新增小节");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("在这里编辑正文");
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await expect(
    page.getByRole("toolbar", { name: "文字格式", exact: true }),
  ).toBeVisible();
  await h.capture("editor-format");
  await page.getByRole("button", { name: "文字颜色", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "紫色文字", exact: true }),
  ).toBeVisible();
  await h.capture("editor-colors");
  await page.getByRole("menuitem", { name: "紫色文字", exact: true }).click();
  await saved();
  assert(
    (await h.state()).selected.blocks.some((block) =>
      JSON.stringify(block.content).includes('"textColor":"purple"'),
    ),
  );
  await page.getByRole("button", { name: "编辑链接", exact: true }).click();
  await page
    .getByLabel("链接地址", { exact: true })
    .fill("https://example.com/design");
  await h.capture("editor-link");
  await page.getByRole("button", { name: "应用链接", exact: true }).click();
  await saved();
  await expect(
    editor.locator('a[href="https://example.com/design"]'),
  ).toContainText("编辑正文");
  await page
    .getByRole("navigation", { name: "文档目录" })
    .getByRole("button", { name: "产品方案", exact: true })
    .click();
  await editor.locator('[data-content-type="paragraph"]').first().hover();
  await page.getByRole("button", { name: "块菜单", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "复制块", exact: true }),
  ).toBeVisible();
  await h.capture("editor-blocks");
  const before = (await h.state()).selected.blocks.length;
  await page.getByRole("menuitem", { name: "复制块", exact: true }).click();
  await saved();
  assert.equal((await h.state()).selected.blocks.length, before + 1);
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await saved();
  assert.equal((await h.state()).selected.blocks.length, before);
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await editor.evaluate((element) => {
    const bytes = Uint8Array.from(
      atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=",
      ),
      (c) => c.charCodeAt(0),
    );
    const clipboardData = new DataTransfer();
    clipboardData.items.add(
      new File([bytes], "图片.png", { type: "image/png" }),
    );
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData,
      }),
    );
  });
  await expect
    .poll(() =>
      editor.locator('img[src^="blob:"]').evaluate((el) => el.naturalWidth),
    )
    .toBe(1);
  await saved();
  await page
    .getByRole("button", { name: "Markdown 预览", exact: true })
    .click();
  await expect
    .poll(() =>
      page.locator(".knowledge-preview img").evaluate((el) => el.naturalWidth),
    )
    .toBe(1);
  await h.capture("editor-image-preview");
  await page.getByRole("button", { name: "关闭预览", exact: true }).click();
  await page.reload();
  await h.open();
  await page
    .getByRole("row", { name: "编辑器验收.md", exact: true })
    .dblclick();
  await expect
    .poll(() =>
      editor.locator('img[src^="blob:"]').evaluate((el) => el.naturalWidth),
    )
    .toBe(1);
  await page.setViewportSize({ width: 820, height: 740 });
  await page.getByRole("button", { name: "文档目录", exact: true }).click();
  await h.capture("editor-narrow");
  assert(
    await h.evaluate(
      "document.querySelector('.knowledge-workbench').scrollWidth <= document.querySelector('.knowledge-workbench').clientWidth + 1",
    ),
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS: actual host renderer editor light/dark, slash keyboard selection, colors/link, block duplicate/undo, image persistence/preview and narrow layout",
  );
} finally {
  await h.close();
}
