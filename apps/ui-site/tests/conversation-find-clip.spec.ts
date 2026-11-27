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
