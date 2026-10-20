import { test, expect } from "@playwright/test";

test("shared capsule geometry and states survive each plugin stylesheet in ShadowRoot", async ({ page }) => {
  await page.goto("/tests/fixtures/capsule-toolbar.html");
  for (const name of ["browser", "files", "review"]) {
    const root = page.locator(`#${name}`);
    for (const theme of ["light", "dark"]) {
      if (theme === "dark") await root.getByRole("button", { name: "Theme", exact: true }).click();
      const group = root.getByRole("group", { name: "Actions" });
      await expect(group).toHaveCSS("height", "32px");
      await expect(group).toHaveCSS("border-radius", "999px");
      const action = root.getByRole("button", { name: "Action", exact: true });
      await expect(action).toHaveCSS("width", "28px");
      await expect(action).toHaveCSS("height", "28px");
      await expect(action).toHaveCSS("border-radius", "50%");
      const soft = await group.evaluate(el => getComputedStyle(el).getPropertyValue("--mu-soft").trim());
      await action.hover();
      const hover = await action.evaluate(el => getComputedStyle(el).backgroundColor);
      expect(hover).not.toBe("rgba(0, 0, 0, 0)");
      await action.click();
      await root.getByRole("button", { name: "Theme", exact: true }).hover();
      await expect(action).toHaveCSS("background-color", hover);
      await expect(root.getByRole("button", { name: "Disabled", exact: true })).toHaveCSS("opacity", "0.4");
      expect(soft).toBeTruthy();
      const menu = root.getByRole("button", { name: "Options", exact: true });
      await expect(menu).toHaveCSS("width", "28px");
      await expect(menu).toHaveCSS("border-radius", "50%");
      await menu.click();
      await expect(page.getByRole("menuitem", { name: "Example", exact: true })).toBeVisible();
      await expect(menu).toHaveAttribute("aria-expanded", "true");
      await page.keyboard.press("Escape");
      await action.click();
    }
  }
  await page.screenshot({ path: "test-results/capsule-toolbar.png" });
});
