import { expect, test, type Locator } from "@playwright/test";

test("form descriptions survive validation and the empty select uses the active locale", async ({ page }) => {
  await page.goto("/tests/fixtures/neutral-controls.html?shadow=1&descriptions=1");
  await expect(page.getByRole("textbox", { name: "Short name" })).toHaveAccessibleDescription(
    "Shown in the workspace Use a short name Required",
  );
  await expect(page.getByRole("textbox", { name: "Notes" })).toHaveAccessibleDescription("Visible to project members");
  await expect(page.getByRole("combobox", { name: "Empty choice" })).toHaveText("Select");
});

for (const theme of ["light", "dark"]) {
  test(`${theme}: color channels report independent keyboard values`, async ({ page }, info) => {
    await page.setViewportSize({ width: 360, height: 720 });
    await page.goto(`/tests/fixtures/neutral-controls.html?theme=${theme}&shadow=1`);
    const trigger = page.getByRole("button", { name: "Color", exact: true });
    await trigger.press("Enter");
    const saturation = page.getByRole("slider", { name: "Color Saturation" });
    const brightness = page.getByRole("slider", { name: "Color Brightness" });
    const hue = page.getByRole("slider", { name: "Color Hue" });
    await expect(hue).toBeVisible();
    await brightness.press("Home");
    await expect(brightness).toHaveValue("0");
    await expect(trigger).toHaveText("#000000");
    await saturation.press("End");
    await expect(saturation).toHaveValue("100");
    await brightness.press("ArrowRight");
    await expect(brightness).toHaveValue("1");
    await expect(saturation).toHaveValue("100");
    await expect(trigger).not.toHaveText("#000000");
    const picker = page.locator(".yomni-color-picker-content");
    const box = await picker.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(360);
    await picker.screenshot({ path: info.outputPath(`color-channels-${theme}.png`), animations: "disabled" });
    await brightness.press("Escape");
    await expect(trigger).toBeFocused();
  });
}

const paint = (node: Locator) =>
  node.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      color: style.color,
      background: style.backgroundColor,
      border: style.borderColor,
      shadow: style.boxShadow,
      outline: style.outlineStyle,
      filter: style.filter,
    };
  });

for (const theme of ["light", "dark"]) {
  test(`${theme}: icon hover paints a centered circle and text controls use continuous corners`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 420, height: 720 });
    await page.goto(`/tests/fixtures/neutral-controls.html?theme=${theme}&shadow=1`);
    const actions = page.getByRole("region", { name: "Buttons" });
    for (const name of ["Icon action", "Chat icon action"]) {
      const action = actions.getByRole("button", { name, exact: true });
      await action.hover();
      await expect.poll(() =>
        action.evaluate((button) => {
          const style = getComputedStyle(button, "::before");
          return {
            circle: style.width === style.height && style.borderTopLeftRadius === "50%",
            centered: style.translate === "-50% -50%",
            painted: style.backgroundColor !== "rgba(0, 0, 0, 0)",
          };
        }),
      ).toEqual({ circle: true, centered: true, painted: true });
    }
    await expect(actions.getByRole("button", { name: "Chat text action" })).toHaveCSS("corner-shape", "superellipse(1.5)");
    const menu = actions.getByRole("button", { name: "More actions" });
    await expect(menu).toHaveCSS("border-radius", "50%");
    await menu.press("Enter");
    await expect(page.locator(".yomni-menu-popover")).toHaveCSS("corner-shape", "superellipse(1.5)");
    await menu.press("Escape");
    await expect(page.getByRole("menu")).not.toBeVisible();
    await actions.getByRole("button", { name: "Chat icon action" }).hover();
    await actions.screenshot({
      path: info.outputPath(`corner-shapes-${theme}.png`),
      animations: "disabled",
    });
  });
}

for (const surface of ["plain", "settings", "shadow"])
  for (const theme of ["light", "dark"]) {
    test(`${surface} ${theme}: ordinary controls stay neutral while keyboard actions and semantic colors work`, async ({
      page,
    }) => {
      await page.goto(
        `/tests/fixtures/neutral-controls.html?theme=${theme}&${surface}=1`,
      );
      const scope = page.locator(".yomni-scope").first();
      await expect(
        page.getByRole("button", { name: "Normal action", exact: true }),
      ).toBeVisible();
      const selectors = [
        ".yomni-button-default",
        ".yomni-icon-button",
        ".yomni-capsule-button",
        ".yomni-input",
        ".yomni-choice-trigger",
        ".yomni-select-trigger",
        ".yomni-tabs-segment .yomni-tabs-indicator",
        ".yomni-card-interactive",
        ".yomni-model-card-title",
        ".yomni-color-picker-trigger",
        ".yomni-reasoning-effort button[aria-pressed=true]",
        ".yomni-conversation-list-item[aria-current=page]",
        ".yomni-prompt-input",
      ];
      for (const selector of selectors) {
        const node = page.locator(selector).first();
        if (selector.includes("tabs-indicator"))
          await page
            .getByRole("tablist", { name: "Sections" })
            .getByRole("tab")
            .first()
            .hover();
        else await node.hover();
        await page.waitForTimeout(220);
        const before = await paint(node);
        await scope.evaluate((el) =>
          (el as HTMLElement).style.setProperty("--yomni-accent", "#02d6af"),
        );
        if (!selector.includes("tabs-indicator")) await node.hover();
        await expect
          .poll(() => paint(node), { message: selector })
          .toEqual(before);
        await scope.evaluate((el) =>
          (el as HTMLElement).style.setProperty("--yomni-accent", "#ef6624"),
        );
      }
      const normal = page.getByRole("button", {
        name: "Normal action",
        exact: true,
      });
      await normal.focus();
      await expect(normal).toHaveCSS("outline-style", "none");
      await expect(normal).toHaveCSS("box-shadow", "none");
      const choice = page.getByRole("combobox", {
        name: "Searchable choice",
        exact: true,
      });
      await choice.focus();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await expect(
        page.getByRole("listbox", { name: "Searchable choice" }),
      ).not.toBeVisible();
      await choice.fill("Bet");
      await expect(
        page.getByRole("option", { name: "Beta", exact: true }),
      ).toBeVisible();
      await page.keyboard.press("Enter");
      await expect(
        page.getByRole("status", { name: "Choice value" }),
      ).toHaveText("beta");
      await page.getByRole("checkbox", { name: "Selected row" }).focus();
      await page.keyboard.press("Space");
      await expect(
        page.getByRole("checkbox", { name: "Selected row" }),
      ).not.toBeChecked();
      const enabled = page.getByRole("switch", {
        name: "Enabled",
        exact: true,
      });
      await expect(enabled).toBeChecked();
      const checkedColor = (await paint(enabled)).background;
      await scope.evaluate((el) =>
        (el as HTMLElement).style.setProperty("--yomni-accent", "#02d6af"),
      );
      await expect(enabled).toHaveCSS(
        "background-color",
        surface === "settings" ? checkedColor : "rgb(2, 214, 175)",
      );
      await enabled.focus();
      await page.keyboard.press("Space");
      await expect(enabled).not.toBeChecked();
      await page.waitForTimeout(220);
      const unchecked = await paint(enabled);
      await scope.evaluate((el) =>
        (el as HTMLElement).style.setProperty("--yomni-accent", "#ef6624"),
      );
      await expect.poll(() => paint(enabled)).toEqual(unchecked);
      const tabs = page.getByRole("tablist", { name: "Sections" });
      await tabs.getByRole("tab", { name: "One", exact: true }).focus();
      await page.keyboard.press("ArrowRight");
      await expect(
        tabs.getByRole("tab", { name: "Two", exact: true }),
      ).toHaveAttribute("aria-selected", "true");
      const primary = page.getByRole("button", {
        name: "Primary action",
        exact: true,
      });
      const primaryFace = () => primary.evaluate((button) =>
        getComputedStyle(button, "::before").backgroundColor,
      );
      const initial = await primaryFace();
      expect(initial).not.toBe("rgba(0, 0, 0, 0)");
      const navigation = page.locator(".yomni-tabs-underline .yomni-tabs-indicator");
      const navigationColor = (await paint(navigation)).background;
      await scope.evaluate((el) =>
        (el as HTMLElement).style.setProperty("--yomni-accent", "#2674d9"),
      );
      await page.waitForTimeout(220);
      expect(await primaryFace()).toBe(initial);
      expect((await paint(navigation)).background).not.toBe(navigationColor);
      await expect(
        page.getByRole("textbox", { name: "Invalid name", exact: true }),
      ).toHaveAttribute("aria-invalid", "true");
      await page
        .getByRole("button", { name: "Open confirmation", exact: true })
        .click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.getByRole("textbox", { name: "Confirmation input" }).focus();
      await expect(
        page.getByRole("textbox", { name: "Confirmation input" }),
      ).toHaveCSS("outline-style", "none");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).not.toBeVisible();
      await page.getByRole("button", { name: "Color", exact: true }).click();
      const swatch = page.getByRole("button", { name: "#3978F6", exact: true });
      await expect(swatch).toHaveCSS("background-color", "rgb(57, 120, 246)");
      await page.keyboard.press("Escape");
      await page.setViewportSize({ width: 760, height: 900 });
      await page.waitForTimeout(300);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: test.info().outputPath(`${surface}-${theme}.png`),
        fullPage: true,
      });
    });
  }
