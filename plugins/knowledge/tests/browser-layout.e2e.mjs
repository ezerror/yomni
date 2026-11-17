import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { startKnowledgeUi } from "./ui-harness.mjs";

const h = await startKnowledgeUi(async ({ act }) => {
  await act("createLibrary", { area: "project", name: "品牌与设计" });
  await act("createFolder", { name: "入职指南" });
  let state = await act("createFolder", { name: "组件规范" });
  const onboarding = state.folders.find((folder) => folder.name === "入职指南");
  await act("createFolder", { name: "第一周", parentId: onboarding.id });
  await act("createFolder", { name: "工具与账号", parentId: onboarding.id });
  await act("createFolder", { name: "字体与颜色" });
  for (const title of ["品牌使用指南.md", "产品设计原则.md", "界面评审记录.md"])
    await act("import", {
      title,
      content: "## 资料\n\n验收暗号是风铃。\n\n- 核对来源\n- 完成审核",
    });
  await act("createLibrary", { area: "project", name: "用户研究" });
  await act("createLibrary", { area: "shared", name: "通用资料" });
  state = await act("setArea", "project");
  await act(
    "selectLibrary",
    state.libraries.find((library) => library.name === "品牌与设计").id,
  );
});
const { page } = h;
await mkdir("artifacts/cue236", { recursive: true });
const capture = async (name) => {
  await page.waitForTimeout(350);
  await page.screenshot({
    path: "artifacts/cue236/" + name + ".png",
    animations: "disabled",
  });
};
try {
  await expect(page.getByRole("tree", { name: "知识库目录" })).toBeVisible();
  await expect(
    page.locator(".yomni-library-file-entry[data-kind=folder]"),
  ).toHaveCount(3);
  await expect(
    page.locator(".yomni-library-file-entry[data-kind=document]"),
  ).toHaveCount(3);
  const columns = await page.evaluate(() => {
    const h = document.querySelector(".yomni-library-file-heading").children;
    const r = document.querySelector(
      ".yomni-library-file-entry[data-kind=document]",
    ).children;
    return Array.from(h)
      .slice(0, 4)
      .map((item, index) =>
        Math.abs(
          item.getBoundingClientRect().left -
            r[index].getBoundingClientRect().left,
        ),
      );
  });
  assert(
    columns.every((delta) => delta <= 1),
    "File rows and column headings align",
  );
  await capture("browse-light");
  await h.setTheme("dark");
  await capture("browse-dark");
  await h.setTheme("light");
  const onboarding = page.getByRole("treeitem", { name: /入职指南/ });
  await onboarding.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("treeitem", { name: /第一周/ })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(
    page.locator(".yomni-library-file-entry[data-kind=folder]"),
  ).toHaveCount(2);
  await capture("nested-folder");
  await page.getByRole("treeitem", { name: /品牌与设计/ }).click();
  const first = page
    .locator(".yomni-library-file-entry[data-kind=document]")
    .first();
  await first.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".bn-editor[contenteditable=true]")).toBeVisible();
  await capture("editor-light");
  await page
    .getByRole("button", { name: "Markdown 预览", exact: true })
    .click();
  await expect(
    page.getByRole("complementary", { name: "Markdown 预览" }),
  ).toContainText("风铃");
  await capture("preview");
  await page.getByRole("button", { name: "返回文件", exact: true }).click();
  await page
    .locator(".yomni-library-file-entry[data-kind=document]")
    .first()
    .click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "移动到…", exact: true }),
  ).toBeVisible();
  await capture("context-menu");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "检索设置", exact: true }).click();
  await capture("settings");
  await page.getByRole("button", { name: "完成", exact: true }).click();
  await page.getByRole("tab", { name: "共享", exact: true }).click();
  await expect(page.getByRole("treeitem", { name: /通用资料/ })).toBeVisible();
  await expect(page.getByRole("treeitem", { name: /品牌与设计/ })).toHaveCount(
    0,
  );
  await capture("shared");
  await page.getByRole("tab", { name: "项目", exact: true }).click();
  for (const width of [900, 760, 600, 420]) {
    await page.setViewportSize({ width, height: 820 });
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      )
      .toBe(true);
    await capture("narrow-" + width);
  }
  assert.deepEqual(h.errors, []);
  console.log(
    "PASS: Cue library layout, real hierarchy, keyboard tree/file open, context menu, preview/settings, project/shared switching, themes and 4 viewport sizes",
  );
} finally {
  await h.close();
}
