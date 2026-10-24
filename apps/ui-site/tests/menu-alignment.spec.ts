import { test, expect } from "@playwright/test";
test("wrapped menu icons align disabled rows, text-only and nested menus keep independent columns", async ({ page }) => {
  await page.goto("/tests/fixtures/menu-alignment.html");
  const mixed = page.getByRole("menu", { name: "Mixed", exact: true });
  const position = (label: string) => mixed.getByRole("menuitem", { name: label, exact: true }).locator("span:last-child").evaluate(el => el.getBoundingClientRect().left);
  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await page.getByRole("button", { name: "Theme", exact: true }).click();
    await expect.poll(async () => Math.abs(await position("Close") - await position("Disabled"))).toBeLessThan(1);
    expect(Math.abs(await position("Plain") - await position("Close"))).toBeLessThan(1);
    await expect(page.getByRole("menu", { name: "Text only", exact: true }).locator(".mu-menu-icon-slot").first()).toHaveCSS("display", "none");
    await expect(page.getByRole("menuitem", { name: "Parent text", exact: true }).locator(".mu-menu-icon-slot")).toHaveCSS("display", "none");
    await expect(page.getByRole("menuitem", { name: "Child icon", exact: true }).locator(".mu-menu-icon-slot")).toHaveCSS("display", "flex");
  }
  await page.getByRole("button", { name: "Toggle icon", exact: true }).click();
  await expect(mixed.locator(".mu-menu-icon-slot").first()).toHaveCSS("display", "none");
});
