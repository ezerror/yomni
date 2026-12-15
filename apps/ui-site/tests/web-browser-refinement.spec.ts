import { test, expect } from "@playwright/test";

test("terminal control labels switch with the interface language", async ({ page }) => {
  for (const [tool, title] of [["open", "Open terminal"], ["send", "Send terminal input"], ["read", "Read terminal"], ["resize", "Resize terminal"], ["wait", "Wait for terminal idle"], ["close", "Close terminal"], ["focus", "Focus terminal"], ["list", "List terminals"]]) {
    await page.goto(`/#/components/tools/terminal_${tool}`);
    await page.getByRole("tab", { name: "EN", exact: true }).click();
    const panel = page.locator(".tools-fixture-preview");
    await expect(panel.locator(".yomni-tool-execution-badge")).toContainText(title!);
    await expect(panel.locator(".yomni-tool-execution-body")).not.toContainText("终端 ID");
  }
});

test("browser operations show meaningful receipts, scripts and snapshots", async ({ page }) => {
  for (const [tool, content] of [["focus", "已切换到标签"], ["close", "标签已关闭"], ["back", "已返回上一页"], ["forward", "已前进到下一页"], ["screenshot", "截图已生成"], ["evaluate", "执行结果"], ["get_tab_content", "设计语言"]]) {
    await page.goto(`/#/components/tools/browser_${tool}`);
    const panel = page.locator(".tools-fixture-preview");
    await expect(panel).toContainText(content!);
    await expect(panel.locator(".yomni-result-data-fields")).toHaveCount(0);
    if (tool === "get_tab_content") await expect(panel.locator(".yomni-browser-page")).toContainText("example.com");
    await page.setViewportSize({ width: 420, height: 850 });
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await panel.screenshot({ path: `test-results/web-browser/${tool}.png` });
    await page.setViewportSize({ width: 1440, height: 1000 });
  }
});

test("web search separates sources and preview, and keeps the query on collapse", async ({ page }) => {
  await page.goto("/#/components/tools/web_search");
  await page.getByRole("tab", { name: "EN", exact: true }).click();
  const panel = page.locator(".tools-fixture-preview");
  const summary = panel.locator(".yomni-tool-execution-summary");
  await expect(summary).toContainText("Searched the web");
  await expect(summary).toContainText("2 sources");
  await expect(panel.locator(".yomni-web-search-parameters")).toHaveCount(0);
  const grid = panel.locator(".yomni-source-grid");
  await expect(grid.getByRole("link", { name: /Open source/ })).toHaveCount(2);
  const reader = panel.locator(".yomni-source-reader");
  await expect(reader).toContainText("Designing a clear visual hierarchy");
  const toggle = panel.locator(".yomni-reader-toggle");
  await toggle.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(grid).toBeVisible();
  await grid.getByRole("button", { name: /Motion that guides attention/ }).click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(reader).toContainText("Motion that guides attention");
  await expect(reader.getByRole("link")).toHaveAttribute("href", "https://example.org/motion");
  await summary.click();
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await expect(summary).toContainText("界面设计 信息层次 动效");
  await expect(reader).not.toBeInViewport();
  await summary.click();
  await expect(summary).toHaveAttribute("aria-expanded", "true");
  await expect(reader).toBeInViewport();
  await panel.screenshot({ path: "test-results/web-browser/search-en.png" });
});

test("all browser tools fit narrow layouts in both themes", async ({ page }) => {
  test.setTimeout(120000);
  for (const mode of ["light", "dark"]) {
    for (const tool of ["create", "navigate", "click", "screenshot", "devtools", "wait", "press_key", "hover", "select_option", "close", "focus", "list", "type", "evaluate", "upload_file", "back", "forward", "get_tab_content"]) {
      await page.goto(`/#/components/tools/browser_${tool}`);
      await page.getByRole("tab", { name: "EN", exact: true }).click();
      await page.getByRole("tab", { name: mode === "dark" ? "Dark" : "Light", exact: true }).click();
      await page.setViewportSize({ width: 420, height: 850 });
      const panel = page.locator(".tools-fixture-preview");
      await expect(panel.locator(".yomni-tool-execution-body")).toBeVisible();
      expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), `${tool} ${mode}`).toBe(true);
      await panel.screenshot({ path: `test-results/web-browser/${tool}-${mode}.png` });
    }
  }
});

