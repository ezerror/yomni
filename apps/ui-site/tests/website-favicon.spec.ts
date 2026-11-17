import { test, expect } from "@playwright/test";

test("website links show favicons and fall back when the icon is unavailable", async ({ page }) => {
  await page.route("https://example.com/favicon.ico?yomni-icon=1", route => route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAA4AAAAOCAIAAACQKrqGAAAAGUlEQVR4nGNkYPjPQBxgIlIdw6hShlGlDAB4DQEbGswWGgAAAABJRU5ErkJggg==", "base64") }));
  await page.route("https://example.org/favicon.ico?yomni-icon=1", route => route.abort());
  await page.goto("/#/components/tools/web_search");
  const panel = page.locator(".tools-fixture-preview");
  await expect(panel.locator(".yomni-web-result-head .yomni-website-favicon")).toHaveCount(2);
  const image = panel.locator('.yomni-website-favicon img[src="https://example.com/favicon.ico?yomni-icon=1"]');
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  await expect(panel.locator(".yomni-website-favicon svg")).toHaveCount(1);
  await expect(panel.locator(".yomni-web-result-external .yomni-website-favicon")).toHaveCount(0);
  await panel.screenshot({ path: "test-results/website-favicon/search.png" });
  await page.goto("/#/components/tools/filesystem_read");
  await expect(page.locator(".tools-fixture-preview .yomni-website-favicon")).toHaveCount(0);
});
