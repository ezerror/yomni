import { test, expect } from "@playwright/test";

test("command menu groups, filters and runs keyboard selection", async ({ page }) => {
  await page.goto("/#/components/command-menu");
  await page.getByRole("button", { name: "打开命令菜单" }).click();
  const dialog = page.getByRole("dialog", { name: "命令菜单" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("group", { name: "最近使用" }).getByRole("option")).toHaveCount(1);
  await dialog.getByRole("tab", { name: "前往" }).click();
  await expect(dialog.getByRole("option")).toHaveCount(2);
  await expect(dialog.getByRole("option", { name: "新对话" })).toHaveCount(0);
  const search = dialog.getByRole("combobox", { name: "搜索命令…" });
  await search.fill("plugin");
  await expect(dialog.getByRole("option")).toHaveCount(1);
  await expect(dialog.getByRole("option", { name: "插件" })).toHaveAttribute("aria-selected", "true");
  await search.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page.getByText("插件", { exact: true }).last()).toBeVisible();
});

test("a conversation excerpt shows the entire literal match below a long title in a narrow menu", async ({ page }) => {
  await page.setViewportSize({ width: 440, height: 760 });
  await page.goto("/#/components/command-menu");
  await page.getByRole("button", { name: "打开命令菜单" }).click();
  const dialog = page.getByRole("dialog", { name: "命令菜单" });
  const input = dialog.getByRole("combobox");
  await input.fill("[line_2250]");

  const option = dialog.getByRole("option");
  await expect(option).toHaveCount(1);
  const mark = option.locator("mark");
  await expect(mark).toHaveText("[Line_2250]");
  const fits = await mark.evaluate((element) => {
    const excerpt = element.parentElement!;
    const title = excerpt.previousElementSibling!;
    const bounds = excerpt.getBoundingClientRect();
    const match = element.getBoundingClientRect();
    return (
      match.left >= bounds.left &&
      match.right <= bounds.right &&
      match.bottom <= bounds.bottom &&
      match.top >= title.getBoundingClientRect().bottom &&
      excerpt.textContent!.split("[Line_2250]")[0]!.length <= 13
    );
  });
  expect(fits).toBe(true);

  await input.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page.getByText(/验证完整的命令输出/).last()).toBeVisible();
});

test("grouped search results keep same-titled conversations distinct and scroll to the selected match", async ({ page }) => {
  await page.setViewportSize({ width: 440, height: 430 });
  await page.goto("/#/components/command-menu");
  await page.getByRole("button", { name: "打开命令菜单" }).click();
  const dialog = page.getByRole("dialog", { name: "命令菜单" });
  const input = dialog.getByRole("combobox");
  await input.fill("grouped_needle");

  const headings = dialog.locator(".yomni-command-menu-subheading");
  const options = dialog.getByRole("option");
  await expect(headings).toHaveCount(2);
  await expect(headings.nth(0)).toContainText("Alpha");
  await expect(headings.nth(1)).toContainText("Beta");
  await expect(options).toHaveCount(6);

  await options.first().hover();
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await input.press("ArrowUp");
  const last = options.last();
  await expect(last).toHaveAttribute("aria-selected", "true");
  await expect(last).toHaveAccessibleName(/同名 Codex 会话 Beta.*工具结果.*Second GROUPED_NEEDLE/);
  await expect(input).toHaveAttribute("aria-activedescendant", (await last.getAttribute("id"))!);
  await expect(last.locator("mark")).toBeInViewport({ ratio: 1 });
  await input.press("Enter");
  await expect(dialog).toBeHidden();
});
