import { test, expect } from "@playwright/test";

test("tool type hierarchy scales and result chrome stays light", async ({ page }) => {
  for (const [tool, selector] of [["web_search", ".yomni-agent-result-items article"], ["terminal_execute", ".yomni-agent-console"]]) {
    await page.goto(`/#/components/tools/${tool}`);
    const panel = page.locator(".tools-fixture-preview");
    await expect(panel.locator(selector).first()).toBeVisible();
    await expect(panel.locator(selector).first()).toHaveCSS("border-top-width", "0px");
    await expect(panel.locator(".yomni-tool-execution-target").first()).toHaveCSS("font-size", "12.5px");
    await panel.screenshot({ path: `test-results/tool-visuals/${tool}-standard.png` });
    await page.setViewportSize({ width: 420, height: 800 });
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.setViewportSize({ width: 1280, height: 900 });
  }
});

test("automatic conversation width follows reference tiers and fixed width survives", async ({ page }) => {
  await page.goto("/#/sample/chat");
  for (const [width, expected] of [[900, "720px"], [1100, "860px"], [1300, "1000px"], [1500, "1120px"], [2000, "1240px"], [2600, "1400px"]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.locator(".site-root").evaluate(el => getComputedStyle(el).getPropertyValue("--yomni-responsive-conversation-width").trim())).toBe(expected);
  }
  await page.evaluate(() => localStorage.setItem("packages/ui-appearance", JSON.stringify({ conversationWidthMode: "fixed", conversationWidth: 960 })));
  await page.reload();
  await expect.poll(() => page.locator(".site-root").evaluate(el => getComputedStyle(el).getPropertyValue("--yomni-conversation-width").trim())).toBe("960px");
});
