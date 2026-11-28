import { expect, test } from "@playwright/test";

test("reveals the active text once it fits inside both opening disclosures", async ({ page }) => {
  await page.goto("/tests/fixtures/conversation-find-clip.html");
  const highlighted = () => page.evaluate(() =>
    Array.from(CSS.highlights.get("yomni-history-search-match") ?? [], range => range.toString()),
  );
  await page.getByRole("button", { name: "Find upper line" }).click();
  expect(await highlighted()).toEqual(["First checklist entry"]);

  const inner = page.locator("#inner-clip");
  const outer = page.locator("#outer-clip");
  await outer.evaluate(node => { (node as HTMLElement).style.height = "52px"; });
  await page.getByRole("button", { name: "Find lower line" }).click();
  await inner.evaluate(node => { (node as HTMLElement).style.height = "100px"; });
  expect(await highlighted()).toEqual([]);
  await outer.evaluate(node => { (node as HTMLElement).style.height = "100px"; });
  await expect.poll(highlighted, { timeout: 750 }).toEqual(["Last checklist entry"]);
});

test("moves a terminal match into the newly mounted plugin renderer", async ({ page }) => {
  await page.goto("/tests/fixtures/conversation-find-clip.html");
  const highlighted = () => page.evaluate(() =>
    Array.from(CSS.highlights.get("yomni-history-search-match") ?? [], (range) => ({
      text: range.toString(),
      renderer: range.startContainer.parentElement?.closest("pre")?.dataset.renderer,
    })),
  );
  await page.getByRole("button", { name: "Find terminal line" }).click();
  expect(await highlighted()).toEqual([{ text: "Terminal last line", renderer: "fallback" }]);

  const replace = page.getByRole("button", { name: "Replace terminal renderer" });
  await replace.click();
  await expect.poll(highlighted).toEqual([{ text: "Terminal last line", renderer: "plugin" }]);
  const log = page.locator('pre[data-renderer="plugin"]');
  expect(await log.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

  await log.evaluate((element) => {
    element.scrollTop = 0;
    const text = element.firstChild as Text;
    text.data += "\nNew line while the terminal is running";
  });
  await expect.poll(highlighted).toEqual([{ text: "Terminal last line", renderer: "plugin" }]);
  expect(await log.evaluate((element) => element.scrollTop)).toBe(0);

  await page.getByRole("button", { name: "Clear match" }).click();
  await replace.click();
  expect(await highlighted()).toEqual([]);
});
