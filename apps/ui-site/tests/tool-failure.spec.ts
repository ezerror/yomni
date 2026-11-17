import { test, expect } from "@playwright/test";

for (const tool of ["filesystem_read", "filesystem_replace_edit"]) {
  test(`${tool} shows one compact failure without approval text`, async ({ page }) => {
    await page.goto(`/#/components/tools/${tool}`);
    await page.getByRole("combobox", { name: "执行状态", exact: true }).click();
    await page.getByRole("option", { name: "执行失败", exact: true }).click();
    const node = page.locator(".tools-fixture-preview .yomni-tool-execution");
    await expect(node.getByRole("alert")).toHaveCount(1);
    await expect(node.getByRole("alert")).toBeVisible();
    await expect(node.locator(".yomni-tool-execution-summary")).not.toContainText("执行失败");
    await expect(node.locator(".yomni-tool-execution-body")).not.toContainText("仅预览");
    await expect(node.locator(".tool-failure")).toHaveCount(0);
    await expect(node.getByRole("alert")).toHaveCSS("border-top-width", "0px");
    await node.screenshot({ path: `test-results/tool-visuals/${tool}-failure.png` });
    await node.locator(".yomni-tool-execution-raw > summary").click();
    await expect(node.locator(".yomni-tool-execution-raw pre").last()).toContainText("error");
  });
}

test("file edits use line change stats instead of a completion pill", async ({ page }) => {
  await page.goto("/#/components/tools/filesystem_replace_edit");
  const summary = page.locator(".tools-fixture-preview .yomni-tool-execution-summary");
  await expect(summary).not.toContainText("完成");
  await expect(summary.locator(".yomni-tool-execution-diff-metric .added")).toHaveText("+2");
  await expect(summary.locator(".yomni-tool-execution-diff-metric .removed")).toHaveText("−2");
});
