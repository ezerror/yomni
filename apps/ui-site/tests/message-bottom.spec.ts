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
  await expect.poll(distance).toBeLessThan(2);
  await expect(button).toHaveCount(0);
  await view.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(button).toBeVisible();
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
  await view.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(button).toBeVisible();
  await button.focus();
  await page.keyboard.press("Enter");
  await expect.poll(distance).toBeLessThan(2);
  await expect(view).toBeFocused();
});
