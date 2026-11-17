import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { startDesktop } from "./desktop-harness.mjs";

const h = await startDesktop();
const { page } = h;
const row = (name) => page.getByRole("row", { name, exact: true });
try {
  await h.open();
  await h.act("createLibrary", { area: "project", name: "项目资料" });
  await h.act("createFolder", { name: "归档" });
  for (const title of ["接口规范.md", "上线检查.md", "产品说明.md"])
    await h.act("import", {
      title,
      content: "# " + title + "\n\n网盘界面验收。",
    });
  await h.setTheme("light");
  await expect(page.getByRole("grid", { name: "文件列表" })).toBeVisible();
  await h.capture("drive-list-light");
  await row("接口规范.md").click();
  await row("上线检查.md").click({ modifiers: ["Control"] });
  await expect(page.locator(".yomni-library-file-summary")).toHaveText(
    "已选择 2 项",
  );
  await expect(page.locator(".bn-editor")).toHaveCount(0);
  await page.getByRole("button", { name: "所选项目操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "移动到…", exact: true }).click();
  await page.getByRole("combobox", { name: "目标文件夹", exact: true }).click();
  await page.getByRole("option", { name: "归档", exact: true }).click();
  await page
    .getByRole("dialog", { name: "移动所选项目", exact: true })
    .getByRole("button", { name: "移动", exact: true })
    .click();
  await expect(row("接口规范.md")).toHaveCount(0);
  await page.getByRole("button", { name: "网格视图", exact: true }).click();
  await h.capture("drive-grid-light");
  await h.setTheme("dark");
  await h.capture("drive-grid-dark");
  await row("归档").focus();
  await page.keyboard.press("Enter");
  await expect(row("接口规范.md")).toBeVisible();
  await expect(row("上线检查.md")).toBeVisible();
  await page.getByRole("button", { name: "项目资料", exact: true }).click();
  await page.getByRole("button", { name: "新建", exact: true }).click();
  await page.getByRole("menuitem", { name: "新建文件夹", exact: true }).click();
  await page.getByLabel("文件夹名称", { exact: true }).fill("空文件夹");
  await page.getByLabel("文件夹名称", { exact: true }).press("Enter");
  await expect(
    page.getByRole("dialog", { name: "新建文件夹", exact: true }),
  ).toBeHidden();
  await row("空文件夹").dblclick();
  await expect(
    page.getByText("这个文件夹还是空的", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".yomni-library-file-heading")).toHaveCount(0);
  await h.capture("drive-empty-dark");
  const actual = await h.state();
  assert.equal(actual.documents.length, 3);
  console.log(
    "PASS: real desktop drive list/grid, multi-selection, batch move, keyboard, new menu, empty state and theme screenshots",
  );
} finally {
  await h.close();
}
