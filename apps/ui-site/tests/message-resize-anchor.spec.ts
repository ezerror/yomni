import { test, expect } from "@playwright/test";

test("width changes preserve the visible reading anchor", async ({ page }) => {
  await page.goto("/#/components/message-scroller");
  const root = page.locator(".yomni-message-scroller").first();
  const view = root.locator(".yomni-message-scroller-viewport");
  await expect(view).toBeVisible();
  const readingHeight = await view.evaluate((el) => el.clientHeight);
  await root.evaluate(el => {
    (el as HTMLElement).style.width = "700px";
    el.querySelectorAll("p").forEach(p => { p.textContent = "内容较长，需要随着面板宽度重新换行。".repeat(30); });
  });
  await expect.poll(() => view.evaluate(el => el.scrollHeight)).toBeGreaterThan(2000);
  await view.evaluate(el => { el.scrollTop = 850; });
  await expect.poll(() => view.evaluate(el => el.scrollTop)).toBe(850);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const anchor = await view.evaluate(el => {
    const top = el.getBoundingClientRect().top;
    const node = Array.from(el.querySelectorAll("[data-message-id], p")).find(node => node.getBoundingClientRect().top >= top)!;
    node.setAttribute("data-resize-anchor", "true");
    return node.getBoundingClientRect().top - top;
  });
  for (const width of [340, 580, 420, 700]) {
    await root.evaluate((el, width) => { (el as HTMLElement).style.width = `${width}px`; }, width);
    await expect.poll(() => view.evaluate((el, offset) => Math.abs(el.querySelector("[data-resize-anchor]")!.getBoundingClientRect().top - el.getBoundingClientRect().top - offset), anchor)).toBeLessThan(1);
    await expect.poll(() => view.evaluate((el) => el.clientHeight)).toBe(readingHeight);
  }

  await root.getByRole("button", { name: /^(回到最新|Jump to latest)$/ }).click();
  const bottomDistance = () => view.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);
  await expect.poll(bottomDistance).toBeLessThan(2);
  await root.evaluate(el => { (el as HTMLElement).style.width = "340px"; });
  await expect.poll(bottomDistance).toBeLessThan(2);
});
