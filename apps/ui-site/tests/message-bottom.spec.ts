import { test, expect } from "@playwright/test";

test("return to bottom restores following and supports keyboard activation", async ({
  page,
}) => {
  await page.goto("/#/components/message-scroller");
  const root = page.locator(".yomni-message-scroller").first();
  const view = root.locator(".yomni-message-scroller-viewport");
  const button = root.locator(".yomni-message-scroller-bottom");
  const distance = () =>
    view.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  await expect(view).toBeVisible();
  const viewportHeight = await view.evaluate((el) => el.clientHeight);
  await expect.poll(distance).toBeLessThan(2);
  await expect(button).toHaveCount(0);
  await view.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(button).toBeVisible();
  const box = await button.boundingBox();
  const readingArea = await view.boundingBox();
  expect(box!.y).toBeGreaterThanOrEqual(readingArea!.y + readingArea!.height);
  expect(await view.evaluate((el) => el.clientHeight)).toBe(viewportHeight);
  await button.hover();
  const tooltip = page.getByRole("tooltip").filter({ hasText: /回到最新|Jump to latest/ });
  await expect(tooltip).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tooltip).toBeHidden();
  await page.screenshot({ path: "test-results/message-bottom.png" });
  await view.evaluate((el) => {
    const p = document.createElement("p");
    p.textContent = "New output ".repeat(200);
    el.firstElementChild!.append(p);
  });
  await expect.poll(() => view.evaluate((el) => el.scrollTop)).toBe(0);
  await button.click();
  await expect.poll(distance).toBeLessThan(2);
  await expect(button).toHaveCount(0);
  await view.evaluate((el) => {
    const p = document.createElement("p");
    p.textContent = "More output ".repeat(200);
    el.firstElementChild!.append(p);
  });
  await expect.poll(distance).toBeLessThan(2);
  await view.press("Home");
  await expect(button).toBeVisible();
  await button.focus();
  await page.keyboard.press("Enter");
  await expect.poll(distance).toBeLessThan(2);
  await expect(view).toBeFocused();
});

test("an explicit return settles through late layout and yields to reader input", async ({ page }) => {
  await page.goto("/tests/fixtures/chat-viewport-width.html?manual-follow");
  const view = page.locator(".yomni-message-scroller-viewport");
  const button = page.getByRole("button", { name: /^(回到最新|Jump to latest)$/ });
  const distance = () => view.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  const grow = () => view.evaluate((el) => {
    const spacer = document.createElement("div");
    spacer.style.height = "127px";
    el.querySelector("article")!.before(spacer);
  });
  await expect(button).toBeVisible();
  await button.press("Enter");
  await expect(view).toBeFocused();
  await expect.poll(distance).toBeLessThan(2);
  await grow();
  await expect.poll(distance).toBeLessThan(2);
  await expect(button).toHaveCount(0);

  await view.press("Home");
  await expect(button).toBeVisible();
  await grow();
  await expect.poll(distance).toBeGreaterThan(127);
  await page.waitForTimeout(700);
  await expect.poll(distance).toBeGreaterThan(127);
});

test("an explicit return follows a running turn through its final layout", async ({ page }) => {
  await page.goto("/tests/fixtures/chat-viewport-width.html?manual-follow&busy");
  const view = page.locator(".yomni-message-scroller-viewport");
  const button = page.getByRole("button", { name: /^(回到最新|Jump to latest)$/ });
  const distance = () => view.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  const grow = () => view.evaluate((el) => {
    const output = document.createElement("div");
    output.style.height = "127px";
    el.firstElementChild!.append(output);
  });

  await button.press("Enter");
  await expect.poll(distance).toBeLessThan(2);
  await page.waitForTimeout(700);
  // Collapsing a live tool group can reposition scrollTop as the rows resize.
  await view.evaluate((el) => { el.scrollTop -= 120; });
  await grow();
  await expect.poll(distance).toBeLessThan(2);
  await page.getByRole("button", { name: "Finish run" }).evaluate((el) => (el as HTMLButtonElement).click());
  await grow();
  await expect.poll(distance).toBeLessThan(2);
  await expect(button).toHaveCount(0);
});
