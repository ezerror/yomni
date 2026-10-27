import { test, expect } from "@playwright/test";

test("side placement aligns to the trigger and flips at the viewport edge", async ({
  page,
}) => {
  await page.goto("/tests/fixtures/cascade-menu.html");
  for (const name of ["Side menu", "Edge menu"]) {
    const trigger = page.getByRole("button", { name });
    await trigger.click();
    const menu = page.getByRole("menu", { name, exact: true });
    await expect(menu).toBeVisible();
    await page.waitForTimeout(300);
    const buttonBox = (await trigger.boundingBox())!;
    const menuBox = (await menu.boundingBox())!;
    expect(
      Math.abs(menuBox.y + menuBox.height - (buttonBox.y + buttonBox.height)),
    ).toBeLessThanOrEqual(3);
    if (name === "Side menu")
      expect(menuBox.x).toBeGreaterThan(buttonBox.x + buttonBox.width);
    else expect(menuBox.x + menuBox.width).toBeLessThan(buttonBox.x);
    await menu.getByRole("menuitem", { name: "First", exact: true }).hover();
    await expect(
      page.getByRole("menu", { name: "First", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
  }
});

for (const side of ["Left", "Right"]) {
  test(`${side} cascading menu protects diagonal movement and switches after a pause`, async ({
    page,
  }) => {
    await page.goto("/tests/fixtures/cascade-menu.html");
    await page.getByRole("button", { name: `${side} menu` }).click();
    const root = page.getByRole("menu", { name: `${side} menu`, exact: true });
    const first = root.getByRole("menuitem", { name: "First", exact: true });
    const second = root.getByRole("menuitem", { name: "Second", exact: true });
    await first.hover();
    const child = page.getByRole("menu", { name: "First", exact: true });
    await expect(child).toBeVisible();
    const a = (await first.boundingBox())!,
      b = (await second.boundingBox())!,
      c = (await child.boundingBox())!;
    const right = c.x > a.x;
    const startX = right ? a.x + a.width - 65 : a.x + 65;
    const endX = right ? a.x + a.width - 8 : a.x + 8;
    await page.mouse.move(startX, a.y + a.height / 2);
    await page.mouse.move(endX, b.y + b.height / 2, { steps: 6 });
    await page.waitForTimeout(100);
    await expect(child).toBeVisible();
    await expect(second).not.toHaveAttribute("data-menu-hovered", "true");
    await expect(
      page.getByRole("menu", { name: "Second", exact: true }),
    ).toBeVisible({ timeout: 800 });
    await page.getByRole("button", { name: "Theme" }).click();
  });
}

test("ordinary hover opens and switches submenus without a fixed delay", async ({
  page,
}) => {
  await page.goto("/tests/fixtures/cascade-menu.html");
  await page.getByRole("button", { name: "Left menu" }).click();
  await page.waitForTimeout(300);
  const first = page.getByRole("menuitem", { name: "First", exact: true });
  const second = page.getByRole("menuitem", { name: "Second", exact: true });
  const a = (await first.boundingBox())!,
    b = (await second.boundingBox())!;
  await page.mouse.move(a.x + a.width - 12, a.y + a.height / 2);
  await expect(first).toHaveAttribute("aria-expanded", "true", {
    timeout: 150,
  });
  await page.mouse.move(b.x + b.width - 12, b.y + b.height / 2);
  await expect(second).toHaveAttribute("aria-expanded", "true", {
    timeout: 150,
  });
});

test("keyboard navigation skips disabled items, enters and returns from submenus", async ({
  page,
}) => {
  await page.goto("/tests/fixtures/cascade-menu.html");
  const trigger = page.getByRole("button", { name: "Left menu" });
  await trigger.focus();
  await trigger.press("Enter");
  const first = page.getByRole("menuitem", { name: "First", exact: true });
  await expect(first).toBeFocused();
  await first.press("ArrowDown");
  const second = page.getByRole("menuitem", { name: "Second", exact: true });
  await expect(second).toBeFocused();
  await second.press("ArrowDown");
  await expect(
    page.getByRole("menuitem", { name: "Plain", exact: true }),
  ).toBeFocused();
  await first.focus();
  await first.press("ArrowRight");
  const child = page.getByRole("menuitem", { name: "Child one" });
  await expect(child).toBeFocused();
  await child.press("ArrowLeft");
  await expect(first).toBeFocused();
  await first.press("Escape");
  await expect(trigger).toBeFocused();
});

test("pointer can enter a submenu, switch rows, and touch opens immediately", async ({
  browser,
}) => {
  const context = await browser.newContext({ hasTouch: true });
  const page = await context.newPage();
  await page.goto("/tests/fixtures/cascade-menu.html");
  await page.getByRole("button", { name: "Left menu" }).tap();
  const first = page.getByRole("menuitem", { name: "First", exact: true });
  await first.tap();
  const child = page.getByRole("menu", { name: "First", exact: true });
  await expect(child).toBeVisible();
  await child.getByRole("menuitem", { name: "Child three" }).hover();
  await expect(child).toBeVisible();
  const second = page.getByRole("menuitem", { name: "Second", exact: true });
  await second.tap();
  await expect(
    page.getByRole("menu", { name: "Second", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("menu", { name: "Left menu", exact: true }),
  ).toBeHidden();
  await context.close();
});
