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
