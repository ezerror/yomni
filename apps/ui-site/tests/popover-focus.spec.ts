import { expect, test } from "@playwright/test";

for (const theme of ["light", "dark"]) {
  test(`${theme}: the status-bar usage card spins during refresh and allows retry`, async ({ page }, info) => {
    await page.setViewportSize({ width: theme === "dark" ? 360 : 800, height: 600 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.clock.install();
    await page.goto(`/tests/fixtures/popover-focus.html?usage=1&theme=${theme}`);
    const trigger = page.getByRole("button", { name: "Model usage", exact: true });
    await expect(page.getByRole("button", { name: "Refresh usage" })).toHaveCount(0);
    await trigger.press("Enter");
    const card = page.getByRole("dialog", { name: "Model usage" });
    const refresh = card.getByRole("button", { name: "Refresh usage" });
    const icon = refresh.locator("svg");
    await expect(icon).toHaveCSS("animation-name", "none");
    await refresh.press("Enter");
    await expect(refresh).toBeDisabled();
    await expect(refresh).toHaveAttribute("aria-busy", "true");
    await expect(icon).toHaveCSS("animation-name", "yomni-control-spin");
    await page.clock.fastForward(5_000);
    await expect(card.getByText("Couldn't load subscription limits. Try refreshing.")).toBeVisible();
    await expect(refresh).toBeEnabled();
    await expect(icon).toHaveCSS("animation-name", "none");
    const bounds = (await card.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(theme === "dark" ? 360 : 800);
    await card.screenshot({ path: info.outputPath(`usage-refresh-${theme}.png`), animations: "disabled" });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await refresh.press("Enter");
    await expect(refresh).toHaveAttribute("aria-busy", "true");
    await expect(icon).toHaveCSS("animation-name", "none");
    await page.clock.fastForward(5_000);
    await expect(refresh).toBeEnabled();
    await expect(card.getByText("Couldn't load subscription limits. Try refreshing.")).toHaveCount(0);
    await refresh.press("Escape");
    await expect(card).toBeHidden();
    await expect(trigger).toBeFocused();
  });
}

test("a footer tooltip does not intercept clicks on its neighboring entry", async ({ page }) => {
  await page.goto("/tests/fixtures/popover-focus.html");
  const hint = page.getByRole("tooltip", { name: "Footer task hint" });
  const updates = page.getByRole("button", { name: "Footer updates" });
  await expect(hint).toBeVisible();
  const hintBox = (await hint.boundingBox())!;
  const buttonBox = (await updates.boundingBox())!;
  const center = { x: buttonBox.x + buttonBox.width / 2, y: buttonBox.y + buttonBox.height / 2 };
  expect(center.x).toBeGreaterThan(hintBox.x);
  expect(center.x).toBeLessThan(hintBox.x + hintBox.width);
  expect(center.y).toBeGreaterThan(hintBox.y);
  expect(center.y).toBeLessThan(hintBox.y + hintBox.height);
  await updates.click();
  await expect(page.getByLabel("Footer clicks")).toHaveText("1");
});

test("popover opening focuses its surface, then supports keyboard navigation and return", async ({ page }) => {
  await page.goto("/tests/fixtures/popover-focus.html");
  const cases = [
    { trigger: "后台任务", surface: ".yomni-task-center", first: "筛选任务" },
    { trigger: "上下文占用", surface: ".yomni-context-popover", first: "上下文窗口" },
    { trigger: "主题色", surface: ".yomni-color-picker-content", first: "#3978F6" },
    { trigger: "可用变量", surface: ".yomni-variable-popover", first: "{{session_id}}" },
  ];
  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await page.getByRole("button", { name: "切换主题" }).click();
    for (const item of cases) {
      const trigger = page.getByRole("button", { name: item.trigger, exact: true });
      for (const mode of ["mouse", "keyboard"]) {
        if (mode === "mouse") await trigger.click();
        else { await trigger.focus(); await page.keyboard.press("Enter"); }
        const surface = page.locator(item.surface);
        await expect(surface).toBeVisible();
        await expect(surface).toBeFocused();
        await page.mouse.move(1300, 900);
        await page.waitForTimeout(350);
        await expect(page.getByRole("tooltip", { name: "筛选任务" })).toHaveCount(0);
        await page.keyboard.press("Tab");
        await expect(surface.getByRole("button", { name: item.first, exact: false }).first()).toBeFocused();
        if (item.trigger === "后台任务") await surface.getByRole("button", { name: "关闭任务列表" }).click();
        else { await surface.focus(); await page.keyboard.press("Escape"); }
        await expect(trigger).toBeFocused();
      }
    }
  }
});

test("the compact task entry opens above the status bar and uses the shared task actions", async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 400 });
  await page.goto("/tests/fixtures/popover-focus.html");
  const trigger = page.getByRole("button", { name: "Background tasks" });
  await expect(trigger).toHaveText("1");
  await expect(trigger).toHaveAccessibleDescription("1 in progress, 50%");
  await trigger.press("Enter");
  const surface = page.getByRole("dialog", { name: "Background tasks" });
  await expect(surface).toHaveAttribute("data-side", "top");
  await expect(surface).toBeFocused();
  await expect(surface.getByRole("progressbar")).toHaveAttribute("value", "50");
  await surface.getByRole("button", { name: "Cancel Example download" }).click();
  await expect(trigger).toHaveAccessibleDescription("No tasks in progress");
  await surface.getByRole("button", { name: "Completed records" }).click();
  await expect(surface.getByText("Cancelled", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await page.getByRole("button", { name: "后台任务", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "后台任务" })).toContainText("暂无进行中的任务");
});
