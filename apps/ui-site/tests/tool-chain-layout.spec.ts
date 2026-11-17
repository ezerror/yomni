import { test, expect } from "@playwright/test";

test("tool previews share a chain and align headings with their bodies", async ({ page }) => {
  for (const tool of ["web_fetch", "web_search", "filesystem_read", "terminal_execute", "browser_click", "todo_manage", "ask_user_question"]) {
    await page.goto(`/#/components/tools/${tool}`);
    const panel = page.locator(".tools-fixture-preview");
    await expect(panel.locator(".yomni-tool-execution-chain")).toHaveCount(1);
    if (["todo_manage", "ask_user_question"].includes(tool)) {
      await expect(panel.locator(".yomni-tool-execution-chain-content")).toBeVisible();
      continue;
    }
    const heading = await panel.locator(".yomni-tool-execution-badge").boundingBox();
    const body = await panel.locator(".yomni-tool-execution-body").boundingBox();
    expect(heading).not.toBeNull();
    expect(body).not.toBeNull();
    expect(Math.abs(heading!.x - body!.x), tool).toBeLessThanOrEqual(2);
    await panel.screenshot({ path: `test-results/tool-chain/${tool}.png` });
  }
});
