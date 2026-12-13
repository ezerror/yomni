import { expect, test } from "@playwright/test";

for (const surface of ["plain", "settings", "shadow"]) {
  test(`${surface}: standard controls keep their height next to a taller toolbar`, async ({
    page,
  }) => {
    await page.goto(`/tests/fixtures/neutral-controls.html?${surface}=1`);
    for (const control of [
      page.getByRole("button", { name: "Normal action" }),
      page.getByRole("button", { name: "Primary action" }),
      page.getByRole("textbox", { name: "Name", exact: true }),
      page.getByRole("combobox", { name: "Choice", exact: true }),
    ]) {
      await expect(control).toHaveCSS("height", "30px");
    }
    const icon = page.getByRole("button", { name: "Icon action", exact: true });
    await expect(icon).toHaveCSS("width", "26px");
    await expect(icon).toHaveCSS("height", "26px");
  });
}

for (const dir of ["ltr", "rtl"]) {
  test(`switch respects both ends of a resized track in ${dir}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/tests/fixtures/neutral-controls.html?shadow=1");
    const control = page.getByRole("switch", { name: "Enabled", exact: true });
    await control.evaluate((el, direction) => {
      el.setAttribute("dir", direction);
      const style = (el as HTMLElement).style;
      style.setProperty("--yomni-switch-width", "40px");
      style.setProperty("--yomni-switch-height", "22px");
      style.setProperty("--yomni-switch-thumb-size", "16px");
    }, dir);
    const thumb = control.locator(".yomni-switch-thumb");
    // The global reduced-motion rule uses a microsecond for transitionend.
    const durations = await thumb.evaluate((el) =>
      getComputedStyle(el).transitionDuration.split(",").map(Number.parseFloat),
    );
    expect(Math.max(...durations)).toBeLessThan(0.001);
    for (const checked of [true, false]) {
      if (!checked) await control.press("Space");
      await expect(control).toBeChecked({ checked });
      const [track, knob] = await Promise.all([
        control.boundingBox(),
        thumb.boundingBox(),
      ]);
      const gap =
        checked === (dir === "ltr")
          ? track!.x + track!.width - (knob!.x + knob!.width)
          : knob!.x - track!.x;
      expect(gap).toBeCloseTo(knob!.y - track!.y, 1);
      expect(gap).toBeGreaterThan(1);
    }
  });
}

for (const theme of ["light", "dark"]) {
  test(`${theme}: only the action responds when a setting row is not clickable`, async ({
    page,
  }) => {
    await page.goto(
      `/tests/fixtures/neutral-controls.html?settings&shadow&row&theme=${theme}`,
    );
    const row = page
      .locator(".yomni-form-item-inline")
      .filter({ hasText: "Tool approvals" });
    const button = row.getByRole("button", { name: "Manage" });
    const face = () =>
      button.evaluate((el) => getComputedStyle(el, "::before").backgroundColor);
    const initial = await face();
    await row.getByText("Tool approvals", { exact: true }).hover();
    await expect(row).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await button.hover();
    await expect.poll(face).not.toEqual(initial);
    await expect(row).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await button.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
  });
}
