import { test, expect } from "@playwright/test";

test("many tabs stay inside the group and reveal the active tab after selection and resize", async ({ page }) => {
  await page.goto("/tests/fixtures/panel-tabs.html");
  const strip = page.locator(".mu-panel-tab-viewport");
  const visible = () => strip.evaluate(node => {
    const active = node.querySelector('[aria-selected="true"]')!.closest("[data-panel-tab-id]")!;
    const a = active.getBoundingClientRect(), b = node.getBoundingClientRect();
    return a.left >= b.left - 1 && a.right <= b.right + 1;
  });
  await expect.poll(visible).toBe(true);
  await page.getByRole("button", { name: "Resize", exact: true }).click();
  await expect.poll(visible).toBe(true);
  const bounds = await page.locator("[data-header]").boundingBox();
  const tools = await page.locator("[data-tools]").boundingBox();
  expect(tools!.x + tools!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width + 1);
  await page.getByRole("button", { name: "First", exact: true }).click();
  await expect.poll(visible).toBe(true);
  await expect.poll(() => strip.evaluate(node => node.scrollLeft)).toBe(0);
});

test("search, close and keyboard selection work across themes in a ShadowRoot", async ({ page }) => {
  await page.goto("/tests/fixtures/panel-tabs.html");
  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await page.getByRole("button", { name: "Theme", exact: true }).click();
    await page.getByRole("button", { name: "Search tabs", exact: true }).click();
    const search = page.getByRole("textbox", { name: "Search tabs" });
    await expect(search).toBeFocused();
    await search.fill("Document 2 with");
    await expect(page.locator(".mu-panel-tab-list-row")).toHaveCount(1);
    await page.getByRole("button", { name: "Close tab: Document 2 with a long title", exact: true }).click();
    await expect(page.getByRole("status")).toHaveText("No matching tabs");
    await search.fill("Document 17 with");
    await search.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("tab", { name: "Document 17 with a long title", exact: true })).toHaveAttribute("aria-selected", "true");
    if (theme === "light") await page.reload();
  }
});
