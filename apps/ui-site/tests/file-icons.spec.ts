import { test, expect } from "@playwright/test";

for (const theme of ["light", "dark"] as const) {
  test(`shared file icons render real SVG assets in ${theme}`, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem("packages/ui-mode", value), theme);
    await page.goto("/#/components/tools/glob_files");
    const panel = page.locator(".tools-fixture-preview");
    const icons = panel.locator(".yomni-result-directory-list .yomni-file-type-icon");
    await expect(icons).toHaveCount(4);
    for (const icon of await icons.all()) {
      await expect(icon).toHaveAttribute("data-file-icon", "react_ts");
      await expect(icon).toHaveAttribute("data-file-icon-theme", theme);
      await expect.poll(() => icon.evaluate(el => (el as SVGGraphicsElement).getBBox().width)).toBeGreaterThan(5);
    }
    await expect(icons.first().locator("path").first()).toBeAttached();
    await panel.screenshot({ path: `test-results/tool-visuals/file-icons-${theme}.png` });
    await page.goto("/#/components/tools/filesystem_read");
    await expect(page.locator(".tools-fixture-preview .yomni-file-type-icon[data-file-icon='typescript']").first()).toBeVisible();
  });
}
