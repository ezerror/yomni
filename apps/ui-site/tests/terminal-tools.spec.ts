import { test, expect } from "@playwright/test";

test("every terminal control has a compact operation-specific result", async ({ page }) => {
  const cases = [
    ["terminal_open", "终端已打开"], ["terminal_send", "输入已发送"],
    ["terminal_read", "Build completed successfully."], ["terminal_wait", "终端已空闲"],
    ["terminal_resize", "100 × 30"], ["terminal_close", "终端已关闭"],
    ["terminal_focus", "已切换到终端"], ["terminal_list", "终端"],
  ];
  for (const [tool, content] of cases) {
    await page.goto(`/#/components/tools/${tool}`);
    const panel = page.locator(".tools-fixture-preview");
    await expect(panel).toContainText(content!);
    await expect(panel.locator(".yomni-result-data-fields")).toHaveCount(0);
    await expect(panel.locator(".yomni-tool-execution-body")).toBeVisible();
    await panel.screenshot({ path: `test-results/terminal-tools/${tool}.png` });
  }
});

test("terminal wait shows only the receipt and output without raw details", async ({ page }) => {
  for (const mode of ["light", "dark"]) {
    await page.goto("/#/components/tools/terminal_wait");
    await page.getByRole("tab", { name: mode === "dark" ? "深色" : "浅色", exact: true }).click();
    await page.getByRole("combobox", { name: "结果场景", exact: true }).click();
    await page.getByRole("option", { name: "terminal-wait-output", exact: true }).click();
    const panel = page.locator(".tools-fixture-preview");
    const body = panel.locator(".yomni-tool-execution-body");
    await expect(body).toContainText("echo hello");
    await expect(body).not.toContainText("shellPath");
    await expect(body).toContainText("5000 ms");
    await expect(body).not.toContainText("终端 ID");
    await expect(panel).not.toContainText("preview-terminal");
    await expect(body).not.toContainText("4851f43b-ccd3-453f-8ee5-bf58f639507f");
    await expect(body.locator(".yomni-terminal-control-output")).toHaveCount(1);
    await panel.screenshot({ path: `test-results/terminal-tools/wait-${mode}.png` });
    await page.setViewportSize({ width: 420, height: 800 });
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await expect(panel.locator(".yomni-tool-execution-raw")).toHaveCount(0);
    await page.setViewportSize({ width: 1440, height: 1000 });
  }
});

test("terminal headings describe the operation instead of shell metadata", async ({ page }) => {
  await page.goto("/#/components/tools/terminal_send");
  const panel = page.locator(".tools-fixture-preview");
  const command = panel.locator(".yomni-terminal-control-command");
  await expect(command).toBeVisible();
  const input = (await command.innerText()).replace(/^›\s*/, "").replace(/\r?\n/g, "↵");
  expect(input).toBe("npm run build");
  await expect(panel.locator(".yomni-tool-execution-target")).toHaveText("向当前终端发送输入");
  await expect(panel.locator(".yomni-terminal-arg-label").first()).toHaveText("输入");
  await page.goto("/#/components/tools/terminal_resize");
  await expect(panel.locator(".yomni-tool-execution-target")).toHaveText("当前终端 · 100 × 30");
  await page.goto("/#/components/tools/terminal_read");
  await expect(panel.locator(".yomni-tool-execution-target")).toHaveText("当前终端");
});

test("terminal execute uses the description as heading and keeps command output together", async ({ page }) => {
  await page.goto("/#/components/tools/terminal_execute");
  const panel = page.locator(".tools-fixture-preview");
  await expect(panel.locator(".yomni-tool-execution-target")).toHaveText("构建项目并检查产物");
  await expect(panel.locator(".yomni-agent-terminal")).toContainText("npm run build");
  await expect(panel.locator(".yomni-agent-terminal")).not.toContainText("D:/projects/yomni");
  await page.getByRole("combobox", { name: "执行状态", exact: true }).click();
  await page.getByRole("option", { name: "执行失败", exact: true }).click();
  await expect(panel.getByRole("alert")).toHaveCount(1);
  const failedConsole = panel.locator(".yomni-terminal-failure-console");
  await expect(failedConsole).toContainText("vite building");
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true,
      value: (text: string) => {
        document.body.dataset.copiedTerminalText = text;
        return Promise.resolve();
      },
    });
  });
  await failedConsole.getByRole("button", { name: "复制命令" }).press("Enter");
  await expect(page.locator("body")).toHaveAttribute("data-copied-terminal-text", "npm run build");
  await failedConsole.getByRole("button", { name: "复制输出" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-copied-terminal-text", /vite building/);
});

test("timeout is a failed execution with a warning badge and preserved partial output", async ({ page }) => {
  await page.goto("/#/components/tools/terminal_execute");
  await page.getByRole("combobox", { name: "结果场景", exact: true }).click();
  await page.getByRole("option", { name: "terminal-timeout-output", exact: true }).click();
  await page.getByRole("combobox", { name: "执行状态", exact: true }).click();
  await page.getByRole("option", { name: "已完成", exact: true }).click();
  const node = page.locator(".tools-fixture-preview .yomni-tool-execution");
  await expect(node).toHaveAttribute("data-state", "failed");
  await expect(node.locator(".yomni-tool-execution-metric")).toHaveText("超时");
  await expect(node.getByRole("alert")).toHaveText("命令执行超时");
  await expect(node.locator("[data-console-text=output] pre")).toHaveText("started");
  await expect(node.locator(".yomni-agent-terminal-input")).toHaveCount(0);
});
