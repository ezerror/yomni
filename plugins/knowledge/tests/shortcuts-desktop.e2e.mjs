import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { startDesktop } from "./desktop-harness.mjs";

const h = await startDesktop();
const { page } = h;
const search = page.getByRole("textbox", { name: "搜索知识库", exact: true });
const row = () => page.getByRole("row", { name: "快捷键验收.md", exact: true });
const editor = page.locator(
  ".knowledge-workbench .bn-editor[contenteditable=true]",
);
const saved = () =>
  expect(page.locator(".knowledge-editor-toolbar [role=status]")).toHaveText(
    "已保存",
    { timeout: 10000 },
  );

try {
  await h.open();
  await h.act("createLibrary", { area: "project", name: "快捷键验收" });
  await h.act("import", { title: "快捷键验收.md", content: "快捷键示例文字" });
  await row().click();
  await page.keyboard.press("Control+k");
  await expect(
    page.getByRole("combobox", { name: "搜索对话或运行命令…" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await row().focus();
  await page.keyboard.press("Control+f");
  await expect(search).toBeFocused();
  await search.fill("示例");
  await row().click();
  await page.keyboard.press("Meta+f");
  await expect(search).toBeFocused();
  assert.deepEqual(
    await search.evaluate((input) => [
      input.selectionStart,
      input.selectionEnd,
    ]),
    [0, 2],
  );
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "搜索结果" })).toBeVisible();
  await page.getByRole("button", { name: "返回目录", exact: true }).click();
  await row().click();
  await page.keyboard.press("F2");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await row().click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: /重命名.*F2/ }),
  ).toBeVisible();
  await h.capture("shortcuts-menu-light");
  await page.keyboard.press("Escape");
  await row().focus();
  await page.keyboard.press("Enter");
  await expect(editor).toBeVisible();
  await expect(page.locator(".knowledge-block-scroll")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await editor.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Shift+End");
  await expect(editor).toBeFocused();
  await expect
    .poll(() =>
      editor.evaluate((element) =>
        (
          element.getRootNode().getSelection?.() ??
          element.ownerDocument.getSelection()
        )?.toString(),
      ),
    )
    .toBe("快捷键示例文字");
  await page.keyboard.press("Control+b");
  await expect(editor.locator("strong")).toHaveText("快捷键示例文字");
  await page.keyboard.press("Control+s");
  await saved();
  await expect
    .poll(async () => (await h.state()).selected.content)
    .toMatch(/\*\*快捷键示例文字\*\*/);
  await page.keyboard.press("Control+z");
  await expect(editor.locator("strong")).toHaveCount(0);
  await saved();
  await expect
    .poll(async () => (await h.state()).selected.content)
    .not.toMatch(/\*\*/);
  await page.keyboard.press("Control+y");
  await expect(editor.locator("strong")).toHaveText("快捷键示例文字");
  await saved();
  await expect
    .poll(async () => (await h.state()).selected.content)
    .toMatch(/\*\*快捷键示例文字\*\*/);
  await page.keyboard.press("Control+k");
  const link = page.getByRole("textbox", { name: "链接地址", exact: true });
  await expect(link).toBeVisible();
  await link.focus();
  await page.keyboard.press("Control+f");
  await expect(link).toBeFocused();
  await page.keyboard.press("Escape");
  await editor.click();
  await page.keyboard.press("Control+Shift+p");
  await expect(
    page.getByRole("combobox", { name: "搜索对话或运行命令…" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await editor.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Shift+End");
  await expect(
    page.getByRole("toolbar", { name: "文字格式", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Control+f");
  await expect(search).toBeFocused();
  await expect(
    page.getByRole("toolbar", { name: "文字格式", exact: true }),
  ).toHaveCount(0);
  await search.hover();
  await expect(
    page.getByRole("tooltip", { name: "搜索知识库 (Ctrl+F)" }),
  ).toBeVisible();
  await h.capture("shortcuts-search-light");
  await h.setTheme("dark");
  await h.capture("shortcuts-search-dark");
  await page.setViewportSize({ width: 760, height: 760 });
  await editor.click();
  await page.keyboard.press("Control+f");
  await expect(search).toBeFocused();
  await h.capture("shortcuts-search-narrow");
  console.log(
    "PASS: knowledge search/save, file shortcuts, editor bold/undo/redo/link in the real ShadowRoot host, dialog isolation and theme/narrow screenshots",
  );
} catch (error) {
  await h.capture("shortcuts-failure").catch(() => {});
  console.error(
    "Editor failure state:",
    await editor
      .evaluate((element) => ({
        html: element.innerHTML,
        selection: (
          element.getRootNode().getSelection?.() ??
          element.ownerDocument.getSelection()
        )?.toString(),
        focused: element.getRootNode().activeElement?.outerHTML?.slice(0, 200),
      }))
      .catch(() => null),
  );
  throw error;
} finally {
  await h.close();
}
