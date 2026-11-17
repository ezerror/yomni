import { test, expect } from "@playwright/test";

test("address input stays inside its capsule and leaves neutral hover visible", async ({ page }) => {
  await page.goto("/tests/fixtures/capsule-toolbar.html");
  const root = page.locator("#browser");
  const capsule = root.locator(".browser-address");
  const input = root.getByRole("combobox", { name: "Address", exact: true });
  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await root.getByRole("button", { name: "Theme", exact: true }).click();
    await page.mouse.move(1400, 900);
    const normal = await capsule.evaluate(el => getComputedStyle(el).backgroundColor);
    const before = await capsule.boundingBox();
    const bounds = await input.boundingBox();
    expect(bounds!.y).toBeGreaterThanOrEqual(before!.y);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(before!.y + before!.height);
    await expect(input).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await input.hover();
    expect(await capsule.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe(normal);
    expect(await capsule.boundingBox()).toEqual(before);
    await input.click();
    await expect(input).toHaveCSS("text-align", "left");
    await input.fill("example");
    await expect(page.getByRole("option", { name: /example.com/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await root.getByRole("button", { name: "Theme", exact: true }).focus();
  }
});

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
      const secondary = root.getByRole("button", { name: "Secondary action", exact: true });
      for (const color of ["rgb(200, 60, 40)", "rgb(40, 100, 210)"]) {
        await group.evaluate((el, color) => (el as HTMLElement).style.setProperty("--yomni-accent", color), color);
        await secondary.hover();
        const ink = await group.evaluate(el => getComputedStyle(el).color);
        await expect(secondary).toHaveCSS("color", ink);
        expect(await secondary.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
      }
      const secondaryDisabled = root.getByRole("button", { name: "Secondary disabled", exact: true });
      await secondaryDisabled.hover({ force: true });
      await expect(secondaryDisabled).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      const soft = await group.evaluate(el => getComputedStyle(el).getPropertyValue("--yomni-soft").trim());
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
