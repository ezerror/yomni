import { expect, test, type Locator } from "@playwright/test";

const fixture = "/tests/fixtures/terminal-log-follow.html";
const outputSelector = '[data-console-text="output"] > pre';
const bottomGap = (log: Locator) =>
  log.evaluate((view) => Math.abs(view.scrollHeight - view.clientHeight - view.scrollTop));

for (const [source, query] of [["native command", ""], ["terminal plugin", "?plugin"]] as const) {
  test(`${source} releases hidden output and restores the reading position`, async ({ page }) => {
    await page.goto(fixture + query);
    const log = page.locator(outputSelector);
    const toggle = page.getByRole("button", { name: "Toggle log" });
    await expect.poll(() => bottomGap(log)).toBeLessThanOrEqual(1);
    await log.hover();
    await page.mouse.wheel(0, -130);
    const scrollTop = () => log.evaluate((view) => view.scrollTop);
    await expect.poll(scrollTop).toBeLessThan(200);
    const readingPosition = await scrollTop();
    expect(readingPosition).toBeGreaterThan(0);

    await toggle.press("Enter");
    await expect(log).toHaveCount(0);
    await page.getByRole("button", { name: "Append batch" }).click();
    await expect(log).toHaveCount(0);
    await toggle.press("Enter");
    await expect(log).toContainText("OUT 60");
    await expect.poll(scrollTop).toBe(readingPosition);

    await log.press("End");
    await expect.poll(() => bottomGap(log)).toBeLessThanOrEqual(1);
    await toggle.click();
    await expect(log).toHaveCount(0);
    await page.getByRole("button", { name: "Finish" }).click();
    await expect(log).toHaveCount(0);
    await toggle.click();
    await expect(log).toContainText("OUT 90");
    await expect.poll(() => bottomGap(log)).toBeLessThanOrEqual(1);
  });

  test(`${source} output follows the live tail and respects history reading`, async ({ page }) => {
    await page.goto(fixture + query);
    const log = page.locator(outputSelector);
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

  test(`${source} copies command and all currently loaded output independently`, async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto(fixture + query);
    const clipboard = () => page.evaluate(async () =>
      (await navigator.clipboard.readText()).replaceAll("\r\n", "\n"));
    const log = page.locator(outputSelector);
    await expect.poll(() => bottomGap(log)).toBeLessThanOrEqual(1);

    await page.getByRole("button", { name: "Copy command" }).press("Enter");
    await expect.poll(clipboard).toBe("Write-Output 'first'\nWrite-Output 'second'");

    const copyOutput = page.getByRole("button", { name: "Copy output" });
    const originalOutput = await log.textContent();
    await copyOutput.click();
    await expect.poll(clipboard).toBe(originalOutput);

    await page.getByRole("button", { name: "Append batch" }).click();
    await expect(log).toContainText("OUT 60");
    const updatedOutput = await log.textContent();
    await copyOutput.press("Enter");
    await expect.poll(clipboard).toBe(updatedOutput);
    await expect.poll(() => bottomGap(log)).toBeLessThanOrEqual(1);
  });
}

test("a historical log starts at the beginning", async ({ page }) => {
  await page.goto(fixture + "?history");
  const log = page.locator(outputSelector);
  await expect(log).toContainText("OUT 30");
  expect(await log.evaluate((view) => view.scrollTop)).toBe(0);
  expect(await bottomGap(log)).toBeGreaterThan(0);
});
