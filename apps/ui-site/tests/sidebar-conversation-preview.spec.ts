import { expect, test } from "@playwright/test";

for (const theme of ["light", "dark"]) {
  test(`${theme}: sidebar row and hover preview have distinct continuous corner sizes`, async ({ page }, info) => {
    await page.setViewportSize({ width: 680, height: 172 });
    await page.goto(`/tests/fixtures/sidebar-conversation-preview.html?theme=${theme}`);
    const row = page.locator(".conversation-row");
    const title = page.getByRole("button", { name: "整理 Workflow 插件工作台", exact: true });
    await title.hover();
    const preview = page.locator('.yomni-tooltip[data-variant="preview"]');
    await expect(preview).toBeVisible();
    await expect(row).toHaveCSS("--yomni-sidebar-row-radius", "10px");
    await expect(row).toHaveCSS("border-radius", "10px");
    await expect(row).toHaveCSS("corner-shape", "superellipse(1.5)");
    await expect(row).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(preview).toHaveAttribute("data-side", "right");
    await expect(preview).toHaveCSS("border-radius", "15px");
    await expect(preview.locator("strong")).toHaveText("整理 Workflow 插件工作台");
    await expect(preview.locator("time")).toHaveText("3 周前");
    await expect(preview.locator(".yomni-sidebar-chat-preview-detail > span")).toHaveText("pal");
    await page.screenshot({ path: info.outputPath(`sidebar-preview-${theme}.png`), animations: "disabled" });
    await page.keyboard.press("Escape");
    await expect(preview).toBeHidden();
    await page.setViewportSize({ width: 390, height: 232 });
    await title.focus();
    await expect(preview).toBeVisible();
    const bounds = (await preview.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  });
}
