import { expect, test } from "@playwright/test";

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
