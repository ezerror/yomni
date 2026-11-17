import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { startKnowledgeUi } from "./ui-harness.mjs";

const h = await startKnowledgeUi(async ({ act }) => {
  await act("createLibrary", { area: "project", name: "产品资料" });
  await act("createFolder", { name: "归档" });
  for (const name of ["接口约定.md", "发布流程.md", "验收清单.md"])
    await act("import", {
      title: name,
      content: "# " + name + "\n\n保留检索内容。",
    });
});
const { page } = h;
const entry = (name) => page.getByRole("row", { name, exact: true });
const screenshot = (name) =>
  page.screenshot({
    path: `artifacts/cue236/drive-${name}.png`,
    animations: "disabled",
  });
try {
  await expect(page.getByRole("grid", { name: "文件列表" })).toBeVisible();
  await expect(page.locator(".yomni-library-file-entry").first()).toHaveAttribute(
    "data-kind",
    "folder",
  );
  await entry("接口约定.md").click();
  await expect(entry("接口约定.md")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".bn-editor")).toHaveCount(0);
  await entry("发布流程.md").click({ modifiers: ["Control"] });
  await expect(page.locator(".yomni-library-file-summary")).toHaveText(
    "已选择 2 项",
  );
  await screenshot("selection");
  await page.keyboard.press("Control+a");
  await expect(
    page.locator(".yomni-library-file-entry[aria-selected=true]"),
  ).toHaveCount(4);
  await page.keyboard.press("Escape");
  await expect(
    page.locator(".yomni-library-file-entry[aria-selected=true]"),
  ).toHaveCount(0);
  const rows = page.locator(".yomni-library-file-entry");
  await rows.nth(1).click();
  await rows.nth(3).click({ modifiers: ["Shift"] });
  await expect(
    page.locator(".yomni-library-file-entry[aria-selected=true]"),
  ).toHaveCount(3);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "网格视图", exact: true }).click();
  await expect(page.locator(".yomni-library-file-browser")).toHaveAttribute(
    "data-view",
    "grid",
  );
  const beforeWidth = await entry("归档").evaluate(
    (el) => el.getBoundingClientRect().width,
  );
  const folderSpacing = await entry("归档").evaluate((el) => {
    const art = el
      .querySelector(".yomni-library-folder-art")
      .getBoundingClientRect();
    const name = el
      .querySelector(".yomni-library-file-title")
      .getBoundingClientRect();
    return name.top - art.bottom;
  });
  assert(folderSpacing >= 4, "Folder artwork must not overlap its name");
  const focusStyle = await page
    .getByRole("button", { name: "网格视图", exact: true })
    .evaluate((el) => {
      const style = getComputedStyle(el);
      return { outline: style.outlineStyle, shadow: style.boxShadow };
    });
  assert.deepEqual(focusStyle, { outline: "none", shadow: "none" });
  await page.setViewportSize({ width: 1920, height: 1000 });
  assert.equal(
    await entry("归档").evaluate((el) => el.getBoundingClientRect().width),
    beforeWidth,
    "Grid cards keep their width on large windows",
  );
  await screenshot("grid-light");
  await h.setTheme("dark");
  await screenshot("grid-dark");
  await page.reload();
  await expect(page.locator(".yomni-library-file-browser")).toHaveAttribute(
    "data-view",
    "grid",
  );
  await entry("归档").dblclick();
  await expect(
    page.getByText("这个文件夹还是空的", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".yomni-library-file-heading")).toHaveCount(0);
  await expect(page.locator(".knowledge-new-folder")).toHaveCount(0);
  await screenshot("empty");
  await page.getByRole("button", { name: "产品资料", exact: true }).click();
  await page.getByRole("button", { name: "列表视图", exact: true }).click();
  await entry("接口约定.md").click();
  await entry("发布流程.md").click({ modifiers: ["Control"] });
  await page.getByRole("button", { name: "所选项目操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "移动到…", exact: true }).click();
  await page.getByRole("combobox", { name: "目标文件夹", exact: true }).click();
  await page.getByRole("option", { name: "归档", exact: true }).click();
  await page
    .getByRole("dialog", { name: "移动所选项目", exact: true })
    .getByRole("button", { name: "移动", exact: true })
    .click();
  await expect(entry("接口约定.md")).toHaveCount(0);
  await entry("归档").focus();
  await page.keyboard.press("Enter");
  await expect(entry("接口约定.md")).toBeVisible();
  await expect(entry("发布流程.md")).toBeVisible();
  await entry("接口约定.md").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".bn-editor[contenteditable=true]")).toBeVisible();
  await page.getByRole("button", { name: "返回文件", exact: true }).click();
  await page
    .getByRole("checkbox", { name: "选择全部文件", exact: true })
    .check();
  await page.getByRole("button", { name: "所选项目操作", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "删除 Delete", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "删除所选项目", exact: true })
    .getByRole("button", { name: "删除", exact: true })
    .click();
  await expect(
    page.getByText("这个文件夹还是空的", { exact: true }),
  ).toBeVisible();
  await page.getByLabel("筛选目录", { exact: true }).fill("不存在的目录");
  await expect(page.getByRole("treeitem")).toHaveCount(0);
  await page.getByRole("button", { name: "清除目录筛选", exact: true }).click();
  await expect(page.getByRole("treeitem", { name: /产品资料/ })).toBeVisible();
  await page.getByRole("button", { name: "产品资料", exact: true }).click();
  for (const title of ["拖动资料一.md", "拖动资料二.md"])
    await h.act(
      "import",
      JSON.stringify({ title, content: "批量拖动保留内容" }),
    );
  await entry("拖动资料一.md").click();
  await entry("拖动资料二.md").click({ modifiers: ["Control"] });
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  await entry("拖动资料一.md").dispatchEvent("dragstart", {
    dataTransfer: transfer,
  });
  assert.equal(
    await transfer.evaluate(
      (dt) =>
        JSON.parse(dt.getData("application/x-yomni-knowledge")).items.length,
    ),
    2,
  );
  await entry("归档").dispatchEvent("drop", { dataTransfer: transfer });
  await transfer.dispose();
  await expect(entry("拖动资料一.md")).toHaveCount(0);
  await entry("归档").dblclick();
  await expect(entry("拖动资料一.md")).toBeVisible();
  await expect(entry("拖动资料二.md")).toBeVisible();
  assert.deepEqual(h.errors, []);
  console.log(
    "PASS: drive selection, keyboard, fixed grid size, view persistence, unified empty state, batch move/delete and independent directory filtering",
  );
} finally {
  await h.close();
}
