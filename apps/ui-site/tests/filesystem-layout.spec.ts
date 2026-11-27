import { test, expect } from "@playwright/test";

for (const theme of ["light", "dark"]) {
  test(`filesystem reading layout stays compact in ${theme}`, async ({ page }) => {
    await page.addInitScript((mode) => localStorage.setItem("packages/ui-mode", mode), theme);
    await page.goto("/#/components/tools/filesystem_read");
    const panel = page.locator(".tools-fixture-preview");
    const summary = panel.locator(".yomni-tool-execution-summary");
    await expect(summary).toContainText("读取目录");
    const node = panel.locator(".yomni-tool-execution");
    const dot = node.locator(".yomni-tool-execution-dot");
    const centered = () => node.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const point = element.querySelector(".yomni-tool-execution-dot")!.getBoundingClientRect();
      return Math.abs(point.y + point.height / 2 - bounds.y - bounds.height / 2);
    });
    await expect.poll(centered).toBeLessThan(1);
    const expandedY = (await dot.boundingBox())!.y;
    await summary.click();
    await expect(summary).toHaveAttribute("aria-expanded", "false");
    await expect.poll(centered).toBeLessThan(1);
    await expect.poll(async () => (await dot.boundingBox())!.y).toBeLessThan(expandedY - 20);
    await summary.click();
    await expect(summary).toHaveAttribute("aria-expanded", "true");
    await expect.poll(centered).toBeLessThan(1);
    await expect(dot).toHaveCSS("background-color", "rgb(34, 197, 94)");
    await expect(summary.locator(".yomni-tool-execution-target")).toHaveText("src");
    const rows = panel.locator(".yomni-result-directory-list > div");
    const boxes = await rows.evaluateAll((nodes) => nodes.map((node) => {
      const rect = node.getBoundingClientRect();
      return { x: rect.x, y: rect.y };
    }));
    expect(boxes.length).toBeGreaterThan(1);
    expect(new Set(boxes.map((box) => box.x)).size).toBe(1);
    expect(boxes[1].y).toBeGreaterThan(boxes[0].y);
    await expect(panel.locator(".yomni-tool-execution-detail")).toHaveCSS("border-left-width", "0px");
    const raw = panel.locator(".yomni-tool-execution-raw");
    const rawToggle = raw.locator("summary");
    await expect(raw.locator("pre")).toHaveCount(0);
    await rawToggle.press("Enter");
    await expect(raw).toHaveAttribute("open", "");
    await expect(raw.locator("pre").first()).toContainText("src/");
    await summary.click();
    await expect(raw.locator("pre")).toHaveCount(0);
    await summary.click();
    await expect(raw.locator("pre").first()).toContainText("src/");
    await rawToggle.press("Enter");
    await expect(raw.locator("pre")).toHaveCount(0);
    await panel.screenshot({ path: `test-results/tool-visuals/filesystem-directory-${theme}.png` });
    await page.getByRole("combobox", { name: "结果场景", exact: true }).click();
    await page.getByRole("option", { name: "file-content", exact: true }).click();
    await expect(panel.locator(".yomni-filesystem-source")).toContainText("export const theme");
    await expect(panel.locator(".yomni-filesystem-line-number")).toHaveText(["1", "2", "3", "4"]);
    await expect(panel.locator(".yomni-filesystem-source-line code").first()).toHaveText("export const theme = {\n");
    await panel.screenshot({ path: `test-results/tool-visuals/filesystem-text-${theme}.png` });
    await page.setViewportSize({ width: 420, height: 800 });
    await expect.poll(() => panel.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThan(2);
    await expect(summary).toBeVisible();
  });
}
