import { test, expect } from "@playwright/test";

test("keyboard closing restores focus to the successor or the new-tab button", async ({ page }) => {
  await page.goto("/tests/fixtures/panel-tabs.html");
  const selectedClose = () => page.locator("[data-panel-tab-id]")
    .filter({ has: page.getByRole("tab", { selected: true }) })
    .getByRole("button", { name: "Close tab", exact: true });
  await selectedClose().press("Enter");
  const successor = page.getByRole("tab", { name: "Document 38 with a long title" });
  await expect(successor).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("tab", { name: "Document 37 with a long title" })).toBeFocused();

  await page.getByRole("button", { name: "One tab", exact: true }).click();
  await selectedClose().press("Space");
  await expect(page.getByRole("tab")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New tab", exact: true })).toBeFocused();
});

test("dock tabs have one keyboard entry and activate after focus moves", async ({ page }) => {
  await page.goto("/tests/fixtures/panel-tabs.html");
  const tabs = page.getByRole("tab");
  const selected = tabs.last();
  await expect(page.locator('[role="tab"]:not([tabindex="-1"])')).toHaveCount(1);
  await selected.focus();
  await page.keyboard.press("ArrowRight");
  await expect(tabs.first()).toBeFocused();
  await expect(selected).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("End");
  await expect(selected).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tabpanel", { name: "Document 0 with a long title" })).toBeVisible();
});

test("confirming an IME candidate does not select the first tab result", async ({ page }) => {
  await page.goto("/tests/fixtures/panel-tabs.html");
  await page.getByRole("button", { name: "Search tabs", exact: true }).click();
  const search = page.getByRole("textbox", { name: "Search tabs" });
  await search.fill("Document 17 with");
  for (const isComposing of [true, false]) {
    await search.dispatchEvent("keydown", { key: "Enter", isComposing, keyCode: 229 });
    await expect(search).toBeFocused();
    await expect(page.getByRole("tab", { name: "Document 39 with a long title" })).toHaveAttribute("aria-selected", "true");
  }
  await search.press("Enter");
  await expect(search).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Document 17 with a long title" })).toHaveAttribute("aria-selected", "true");
});

test("parking a pair of fitting tabs does not introduce a transient list menu", async ({ page }) => {
  await page.goto("/tests/fixtures/panel-tabs.html");
  await page.getByRole("button", { name: "One tab", exact: true }).click();
  await page.getByRole("button", { name: "Add tab", exact: true }).click();
  const menu = page.locator('[data-header] button[aria-label="Search tabs"]');
  const header = page.locator("[data-header]");
  await expect(header.getByRole("tab")).toHaveCount(2);
  await expect(menu).toHaveCount(0);
  await header.evaluate(async node => {
    node.style.display = "none";
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  await expect(menu).toHaveCount(0);
  await header.evaluate(node => { node.style.display = "flex"; });
  await expect(menu).toHaveCount(0);
  await header.evaluate(node => { node.style.width = "128px"; });
  await expect(menu).toBeVisible();
});

test("list appears only when compressed and the add action follows tabs until space runs out", async ({ page }) => {
  await page.goto("/tests/fixtures/panel-tabs.html");
  await expect(page.getByRole("button", { name: "Search tabs", exact: true })).toBeVisible();
  const add = page.locator("[data-add]");
  const right = await add.boundingBox();
  await page.getByRole("button", { name: "One tab", exact: true }).click();
  await expect(page.getByRole("button", { name: "Search tabs", exact: true })).toHaveCount(0);
  const single = await add.boundingBox();
  expect(single!.x).toBeLessThan(right!.x);
  const tab = await page.locator("[data-panel-tab-id]").boundingBox();
  expect(single!.x - (tab!.x + tab!.width)).toBeLessThanOrEqual(5);
  await page.getByRole("button", { name: "Resize", exact: true }).click();
  await expect(page.getByRole("button", { name: "Search tabs", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Add tab", exact: true }).click();
  await expect(page.getByRole("button", { name: "Search tabs", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Add tab", exact: true }).click();
  await expect(page.getByRole("button", { name: "Search tabs", exact: true })).toBeVisible();
  const strip = await page.locator(".yomni-panel-tab-strip").boundingBox();
  const fixed = await add.boundingBox();
  expect(Math.abs(fixed!.x + fixed!.width - strip!.x - strip!.width)).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: "Resize", exact: true }).click();
  await expect(page.getByRole("button", { name: "Search tabs", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Resize", exact: true }).click();
  await expect(page.getByRole("button", { name: "Search tabs", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Added 2" }).locator("..").getByRole("button", { name: "Close tab" }).click();
  await expect(page.getByRole("button", { name: "Search tabs", exact: true })).toHaveCount(0);
  const header = page.locator("[data-header]");
  await header.evaluate((node) => { node.style.width = "132px"; });
  const list = page.getByRole("button", { name: "Search tabs", exact: true });
  await expect(list).toBeVisible();
  await list.click();
  await expect(page.getByRole("textbox", { name: "Search tabs" })).toBeFocused();
  await header.evaluate((node) => { node.style.width = "360px"; });
  await expect(list).toHaveCount(0);
});

test("many tabs stay inside the group and reveal the active tab after selection and resize", async ({ page }) => {
  await page.goto("/tests/fixtures/panel-tabs.html");
  const strip = page.locator(".yomni-panel-tab-viewport");
  const visible = () => strip.evaluate(node => {
    const active = node.querySelector('[aria-selected="true"]')!.closest("[data-panel-tab-id]")!;
    const a = active.getBoundingClientRect(), b = node.getBoundingClientRect();
    return a.left >= b.left - 1 && a.right <= b.right + 1;
  });
  await expect.poll(visible).toBe(true);
  await page.getByRole("button", { name: "Resize", exact: true }).click();
  await expect.poll(visible).toBe(true);
  const activeTitleWidth = () =>
    strip.locator('[aria-selected="true"] > span').evaluate((title) => title.clientWidth);
  await expect.poll(activeTitleWidth).toBeGreaterThanOrEqual(60);
  const bounds = await page.locator("[data-header]").boundingBox();
  const tools = await page.locator("[data-tools]").boundingBox();
  expect(tools!.x + tools!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width + 1);
  await page.getByRole("button", { name: "First", exact: true }).click();
  await expect.poll(visible).toBe(true);
  await expect.poll(() => strip.evaluate(node => node.scrollLeft)).toBe(0);
  await page.locator("[data-header]").evaluate((header) => {
    header.style.width = "184px";
  });
  await expect.poll(visible).toBe(true);
  await expect(page.getByRole("button", { name: "Search tabs", exact: true })).toBeVisible();
});

test("search, close and keyboard selection work across themes in a ShadowRoot", async ({ page }) => {
  await page.goto("/tests/fixtures/panel-tabs.html");
  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await page.getByRole("button", { name: "Theme", exact: true }).click();
    await page.getByRole("button", { name: "Search tabs", exact: true }).click();
    const search = page.getByRole("textbox", { name: "Search tabs" });
    await expect(search).toBeFocused();
    await search.fill("Document 2 with");
    await expect(page.locator(".yomni-panel-tab-list-row")).toHaveCount(1);
    await page.getByRole("button", { name: "Close tab: Document 2 with a long title", exact: true }).click();
    await expect(page.getByRole("status")).toHaveText("No matching tabs");
    await search.fill("Document 17 with");
    await search.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("tab", { name: "Document 17 with a long title", exact: true })).toHaveAttribute("aria-selected", "true");
    if (theme === "light") await page.reload();
  }
});
