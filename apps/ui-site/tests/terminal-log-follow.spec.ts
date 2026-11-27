import { expect, test, type Locator } from "@playwright/test";

const fixture = "/tests/fixtures/terminal-log-follow.html";
const bottomGap = (log: Locator) =>
  log.evaluate((view) => Math.abs(view.scrollHeight - view.clientHeight - view.scrollTop));

for (const [source, query] of [["native command", ""], ["terminal plugin", "?plugin"]] as const) {
  test(`${source} output follows the live tail and respects history reading`, async ({ page }) => {
    await page.goto(fixture + query);
    const log = page.locator(".yomni-agent-console > pre");
    const append = page.getByRole("button", { name: "Append batch" });
    await expect(log).toContainText("OUT 30");
    await expect.poll(() => bottomGap(log)).toBeLessThanOrEqual(1);

    await log.hover();
    await page.mouse.wheel(0, -900);
    await expect.poll(() => log.evaluate((view) => view.scrollTop)).toBe(0);
    await append.click();
    await expect(log).toContainText("OUT 60");
    await expect.poll(() => log.evaluate((view) => view.scrollTop)).toBe(0);

    await log.press("End");
    await expect.poll(() => bottomGap(log)).toBeLessThanOrEqual(1);
    await append.click();
    await expect(log).toContainText("OUT 90");
    await expect.poll(() => bottomGap(log)).toBeLessThanOrEqual(1);
    await page.getByRole("button", { name: "Finish" }).click();
    await expect(log).toContainText("OUT 120");
    await expect.poll(() => bottomGap(log)).toBeLessThanOrEqual(1);
  });
}

test("a historical log starts at the beginning", async ({ page }) => {
  await page.goto(fixture + "?history");
  const log = page.locator(".yomni-agent-console > pre");
  await expect(log).toContainText("OUT 30");
  expect(await log.evaluate((view) => view.scrollTop)).toBe(0);
  expect(await bottomGap(log)).toBeGreaterThan(0);
});
