import { test, expect } from "@playwright/test";

test("search groups file headings and keeps line numbers separate", async ({ page }) => {
  await page.goto("/#/components/tools/grep_search");
  const panel = page.locator(".tools-fixture-preview");
  await expect(panel.locator(".yomni-result-search-group")).toHaveCount(2);
  await expect(panel.locator(".yomni-result-search-line > span").last()).toHaveText("12");
  await expect(panel.locator(".yomni-result-search-line > code").last()).toContainText("colors.blue");
  await page.goto("/#/components/tools/research_project");
  await expect(panel.locator(".yomni-result-search-research")).toContainText("定位主题颜色");
  await expect(panel.locator(".yomni-result-search-group")).toHaveCount(1);
  await panel.locator(".yomni-result-search-research summary").click();
  await expect(panel.locator(".yomni-result-search-group")).toBeHidden();
});

test("web fetch preserves paragraphs and expands the complete text", async ({ page }) => {
  await page.goto("/#/components/tools/web_fetch");
  const body = page.locator(".tools-fixture-preview .yomni-agent-document-body");
  expect(await body.textContent()).toContain("\n\n");
  await expect(body).toHaveCSS("white-space", "pre-wrap");
  await page.locator(".tools-fixture-preview").getByRole("button", { name: "展开", exact: true }).click();
  await expect(page.locator(".tools-fixture-preview .yomni-agent-document")).toHaveClass(/expanded/);
  await expect(body).toHaveCSS("overflow-y", "auto");
  await page.locator(".tools-fixture-preview").getByRole("button", { name: "收起", exact: true }).click();
  expect(await body.textContent()).toContain("\n\n");
});

test("terminal compact controls retain input and stop interactions", async ({ page }) => {
  await page.goto("/#/components/tools/terminal_execute");
  const panel = page.locator(".tools-fixture-preview");
  const stop = panel.getByRole("button", { name: "终止", exact: true });
  await expect(panel.locator(".yomni-tool-execution-header-actions").getByRole("button", { name: "终止", exact: true })).toBeVisible();
  await expect(panel.locator(".yomni-agent-terminal-input button svg")).toBeVisible();
  expect((await stop.boundingBox())!.width).toBeLessThan(100);
  await panel.getByRole("textbox", { name: "终端输入", exact: true }).fill("n");
  await panel.getByRole("button", { name: "发送", exact: true }).click();
  await expect(panel.locator(".yomni-tool-execution")).toHaveAttribute("data-state", "interrupted");
  await expect(panel.locator(".yomni-agent-console")).toContainText("n");
  await expect(panel.getByRole("textbox", { name: "终端输入", exact: true })).toHaveCount(0);
  await page.reload();
  await stop.click();
  await expect(panel.locator(".yomni-tool-execution")).toHaveAttribute("data-state", "interrupted");
  await expect(panel.locator(".yomni-agent-console")).toContainText("用户已手动终止");
  await expect(panel.locator(".yomni-tool-execution-metric")).toHaveText("用户终止");
});

test("five tool result layouts fit narrow containers in light and dark themes", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  for (const theme of ["light", "dark"] as const) {
    await page.goto("/");
    await page.evaluate(value => localStorage.setItem("packages/ui-mode", value), theme);
    await page.reload();
    for (const tool of ["grep_search", "web_search", "web_fetch", "browser_devtools", "terminal_execute"]) {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(`/#/components/tools/${tool}`);
      await expect(page.locator(".site-root")).toHaveAttribute("data-theme", theme);
      const panel = page.locator(".tools-fixture-preview");
      await expect(panel.locator(".yomni-tool-execution-body")).toBeVisible();
      await panel.screenshot({ path: `test-results/tool-layout/${tool}-${theme}.png` });
      await page.setViewportSize({ width: 420, height: 800 });
      expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
  }
  expect(errors).toEqual([]);
});
