import { test, expect } from "@playwright/test";

test("diff follows its container width and unifies additions and removals", async ({ page }) => {
  await page.goto("/#/components/tools/filesystem_replace_edit");
  const diff = page.locator(".tools-fixture-preview .yomni-agent-diff").first();
  await expect(diff).toBeVisible();
  const text = await diff.locator("code").allTextContents();
  const stats = await diff.locator(".yomni-agent-diff-stats").textContent();
  for (const width of [800, 500, 719, 720, 360, 800]) {
    await diff.evaluate((el, width) => { (el as HTMLElement).style.width = `${width}px`; }, width);
    const narrow = width < 720;
    await expect(diff).toHaveAttribute("data-diff-mode", narrow ? "unified" : "split");
    await expect(diff.locator(".yomni-agent-diff-stats")).toHaveText(stats!);
    for (const line of text.filter(line => line.trim())) expect((await diff.locator("code").allTextContents()).join("\n")).toContain(line);
    if (narrow) {
      for (const row of await diff.locator(".yomni-agent-diff-row").all()) await expect(row.locator(".yomni-agent-diff-cell")).toHaveCount(1);
      await expect(diff.locator(".removed").first()).toBeVisible();
      await expect(diff.locator(".added").first()).toBeVisible();
    }
  }
});

test("dark diff colors clearly distinguish additions and removals", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("packages/ui-mode", "dark"));
  await page.goto("/#/components/tools/filesystem_replace_edit");
  const diff = page.locator(".tools-fixture-preview .yomni-agent-diff").first();
  for (const [kind, channel] of [["added", 1], ["removed", 0]] as const) {
    const cell = diff.locator(`.yomni-agent-diff-cell.${kind}`).first();
    await expect(cell).toBeVisible();
    const rgb = await cell.evaluate(el => {
      const color = getComputedStyle(el).backgroundColor;
      return color.match(/[\d.]+/g)!.slice(0, 3).map(value => Number(value) * (color.startsWith("color(srgb") ? 255 : 1));
    });
    expect(rgb[channel]! - rgb[channel === 1 ? 0 : 1]!).toBeGreaterThan(10);
  }
  await diff.screenshot({ path: "test-results/tool-visuals/diff-dark.png" });
});
