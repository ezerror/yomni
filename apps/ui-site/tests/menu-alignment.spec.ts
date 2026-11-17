import { test, expect } from "@playwright/test";
test("standalone menus reserve their own space beside clickable actions in a ShadowRoot", async ({ page }) => {
  await page.goto("/tests/fixtures/menu-alignment.html");
  const actions = page.getByTestId("actions");
  for (const [index, theme] of ["light", "dark"].entries()) {
    if (theme === "dark") await page.getByRole("button", { name: "Theme", exact: true }).click();
    await page.setViewportSize({ width: 640, height: 700 });
    await actions.getByRole("button", { name: "Run", exact: true }).click();
    await expect(actions.locator("output")).toContainText(`${index + 1} runs`);
    const run = (await actions.getByRole("button", { name: "Run", exact: true }).boundingBox())!;
    const menu = actions.getByRole("button", { name: "Actions", exact: true });
    expect((await menu.boundingBox())!.x).toBeGreaterThanOrEqual(run.x + run.width);
    await menu.click();
    await page.getByRole("menuitem", { name: "Inspect", exact: true }).click();
    await expect(actions.locator("output")).toContainText("inspected");
    await menu.press("Enter");
    await expect(page.getByRole("menuitem", { name: "Inspect", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toBeFocused();
  }
});
test("wrapped menu icons align disabled rows, text-only and nested menus keep independent columns", async ({ page }) => {
  await page.goto("/tests/fixtures/menu-alignment.html");
  const mixed = page.getByRole("menu", { name: "Mixed", exact: true });
  const position = (label: string) => mixed.getByRole("menuitem", { name: label, exact: true }).locator("span:last-child").evaluate(el => el.getBoundingClientRect().left);
  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await page.getByRole("button", { name: "Theme", exact: true }).click();
    await expect.poll(async () => Math.abs(await position("Close") - await position("Disabled"))).toBeLessThan(1);
    expect(Math.abs(await position("Plain") - await position("Close"))).toBeLessThan(1);
    await expect(page.getByRole("menu", { name: "Text only", exact: true }).locator(".yomni-menu-icon-slot").first()).toHaveCSS("display", "none");
    await expect(page.getByRole("menuitem", { name: "Parent text", exact: true }).locator(".yomni-menu-icon-slot")).toHaveCSS("display", "none");
    await expect(page.getByRole("menuitem", { name: "Child icon", exact: true }).locator(".yomni-menu-icon-slot")).toHaveCSS("display", "flex");
  }
  await page.getByRole("button", { name: "Toggle icon", exact: true }).click();
  await expect(mixed.locator(".yomni-menu-icon-slot").first()).toHaveCSS("display", "none");
});
