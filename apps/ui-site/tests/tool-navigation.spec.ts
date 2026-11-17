import { test, expect } from "@playwright/test";

test("Tools has a separate top-level entry and a consistent catalog", async ({ page }) => {
  await page.goto("/#/components/tools/web_search");
  const nav = page.locator(".site-top nav");
  await expect(nav.getByRole("link", { name: "Tools", exact: true })).toHaveClass(/active/);
  await expect(nav.getByRole("link", { name: "Components", exact: true })).not.toHaveClass(/active/);
  const sidebar = page.locator(".site-catalog");
  await expect(sidebar.locator(".site-catalog-title")).toHaveText("Tools");
  await expect(sidebar).not.toContainText("基础组件");
  await expect(sidebar.locator(".site-tool-category > .yomni-animated-sidebar-group-heading > .yomni-animated-sidebar-group-label").first()).toHaveCSS("font-size", "12px");
  await expect(sidebar.locator(".site-tool-category .yomni-animated-sidebar-item").first()).toHaveCSS("font-size", "12px");
  await sidebar.screenshot({ path: "test-results/tool-navigation/sidebar.png" });
  await nav.getByRole("link", { name: "Components", exact: true }).click();
  await expect(sidebar.locator(".site-catalog-title")).toHaveText("Components");
  await expect(sidebar.locator(".site-tool-category")).toHaveCount(0);
  await nav.getByRole("link", { name: "Tools", exact: true }).click();
  await expect(sidebar.locator(".site-catalog-title")).toHaveText("Tools");
  await page.getByRole("tab", { name: "EN", exact: true }).click();
  await expect(sidebar).toContainText("File editing");
});
