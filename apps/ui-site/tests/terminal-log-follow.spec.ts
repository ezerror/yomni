import { expect, test, type Locator } from "@playwright/test";

const fixture = "/tests/fixtures/terminal-log-follow.html";
const outputSelector = '[data-console-text="output"] > pre';
const bottomGap = (log: Locator) =>
  log.evaluate((view) => Math.abs(view.scrollHeight - view.clientHeight - view.scrollTop));

for (const followTail of [false, true]) {
  test(`failed native command keeps ${followTail ? "following the output tail" : "the current reading position"}`, async ({ page }) => {
    await page.goto(fixture + "?failure&long");
    const log = page.locator(outputSelector);
    await expect(log).toContainText("OUT 2000 ");
    await expect.poll(() => bottomGap(log)).toBeLessThanOrEqual(1);
    const scrollTop = () => log.evaluate((view) => view.scrollTop);
    const tail = await scrollTop();
    if (!followTail) {
      await log.hover();
      await page.mouse.wheel(0, -800);
      await expect.poll(scrollTop).toBeLessThan(tail - 100);
    }
    const readingPosition = await scrollTop();
    const previousLog = await log.elementHandle();

    await page.getByRole("button", { name: "Fail", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText("Failed");
    await expect(log).toContainText("OUT 4000 ");
    expect(await log.evaluate((view, previous) => view === previous, previousLog)).toBe(true);
    if (followTail) await expect.poll(() => bottomGap(log)).toBeLessThanOrEqual(1);
    else await expect.poll(scrollTop).toBe(readingPosition);
  });
}

test("reading an automatically opened log keeps the activity and tool open on failure", async ({ page }) => {
  await page.goto(fixture + "?failure&auto-activity");
  const log = page.locator(outputSelector);
  await expect.poll(() => bottomGap(log)).toBeLessThanOrEqual(1);
  const scrollTop = () => log.evaluate(view => view.scrollTop);
  const tail = await scrollTop();
  await log.hover();
  await page.mouse.wheel(0, -130);
  await expect.poll(scrollTop).toBeLessThan(tail - 70);
  const position = await scrollTop();
  await page.getByRole("button", { name: "Fail", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Failed");
  await expect(page.getByRole("button", { name: "Terminal activity", exact: true })).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".yomni-tool-execution-summary")).toHaveAttribute("aria-expanded", "true");
  await expect.poll(scrollTop).toBe(position);
});

for (const [source, query] of [["native command", ""], ["terminal plugin", "?plugin"]] as const) {
  test(`${source} previews long recorded output and still copies everything`, async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto(fixture + (query ? query + "&" : "?") + "history&long");
    const log = page.locator(outputSelector);
    const showFull = page.getByRole("button", { name: "Show full output" });
    await expect(log).toContainText("OUT 1 ");
    await expect(showFull).toBeVisible();
    const preview = await log.textContent();
    expect(preview?.length).toBeLessThanOrEqual(4096);
    expect(preview).not.toContain("OUT 2000 ");

    await page.getByRole("button", { name: "Copy output" }).click();
    const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
    await expect.poll(clipboard).toContain("OUT 2000 ");
    await expect(showFull).toBeVisible();
    await showFull.press("Enter");
    await expect(log).toBeFocused();
    await expect(log).toContainText("OUT 2000 ");
    expect(await log.textContent()).toBe((await clipboard()).replaceAll("\r\n", "\n"));
    await log.evaluate((view) => { view.scrollTop = 17500; });

    const toggle = page.getByRole("button", { name: "Toggle log" });
    await toggle.press("Enter");
    await expect(log).toHaveCount(0);
    await toggle.press("Enter");
    await expect(log).toContainText("OUT 2000 ");
    await expect.poll(() => log.evaluate((view) => view.scrollTop)).toBe(17500);
  });

  test(`${source} keeps complete long output visible when a live command finishes`, async ({ page }) => {
    await page.goto(fixture + (query ? query + "&" : "?") + "long");
    const log = page.locator(outputSelector);
    await expect(log).toContainText("OUT 2000 ");
    await page.getByRole("button", { name: "Finish" }).click();
    await expect(log).toContainText("OUT 4000 ");
    await expect(page.getByRole("button", { name: "Show full output" })).toHaveCount(0);
    await expect.poll(() => bottomGap(log)).toBeLessThanOrEqual(1);
  });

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
