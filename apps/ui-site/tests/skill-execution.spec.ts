import { test, expect } from "@playwright/test";

for (const locale of ["zh", "en"]) for (const theme of ["light", "dark"]) {
  test(`plain skill instructions render with a readable title (${locale}, ${theme})`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(theme => localStorage.setItem("packages/ui-mode", theme), theme);
    await page.goto("/#/components/tools/skill_execute");
    if (locale === "en") await page.getByRole("tab", { name: "EN", exact: true }).click();
    const panel = page.locator(".tools-fixture-preview");
    const result = panel.locator(".yomni-extension-result");
    await expect(page.locator(".site-root")).toHaveAttribute("data-theme", theme);
    await expect(panel).toContainText("Analyze");
    await expect(panel.locator(".yomni-extension-content pre")).toContainText("Read the requested project files");
    await expect(result).not.toContainText("command-message");
    await expect(result).not.toContainText("tool-restrictions");
    await expect(panel).toContainText("filesystem_read");
    await expect(panel).not.toContainText("Full result data");
    await expect(panel).not.toContainText("完整返回数据");
    await panel.getByText(locale === "en" ? "Resources" : "资源目录", { exact: true }).click();
    await expect(panel).toContainText("checklist.md");
    await panel.screenshot({ path: `test-results/skill-execute-${locale}-${theme}.png` });
    expect(errors).toEqual([]);
  });
}
