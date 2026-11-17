import { chromium, expect } from "@playwright/test";
import { mkdir } from "node:fs/promises";
const browser = await chromium.launch({ channel: "msedge", headless: true });
const output = "artifacts/tool-gallery";
await mkdir(output, { recursive: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1040 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("http://127.0.0.1:4318");
  await expect(page.locator(".gallery-fixture")).toHaveCount(44);
  await expect(
    page.locator("[data-tool=browser_screenshot] .tool-image"),
  ).toBeVisible();
  await page.waitForTimeout(350);
  await page.screenshot({ path: `${output}/overview.png` });
  await page.getByRole("button", { name: "折叠摘要", exact: true }).click();
  await expect(
    page.locator("[data-tool=web_fetch] .yomni-tool-execution-metric"),
  ).toContainText("字符");
  await page.waitForTimeout(350);
  await page.screenshot({ path: `${output}/summaries.png` });
  await page.getByRole("button", { name: "展开卡片", exact: true }).click();
  const search = page.getByPlaceholder("搜索工具名称…");
  await search.fill("browser_wait");
  await page.getByRole("button", { name: "重放过程", exact: true }).click();
  await expect(
    page.locator('.yomni-tool-execution[data-state="running"]'),
  ).toBeVisible();
  await expect(page.locator(".yomni-tool-execution-metric")).not.toHaveText(
    "0.0 s",
  );
  await page.waitForTimeout(350);
  await page.screenshot({ path: `${output}/waiting.png` });
  await expect(
    page.locator('.yomni-tool-execution[data-state="done"]'),
  ).toBeVisible({
    timeout: 8000,
  });
  await page.getByLabel("工具状态").selectOption("failed");
  await expect(page.locator(".yomni-tool-execution-error")).toBeVisible();
  await page.getByLabel("工具状态").selectOption("interrupted");
  await expect(page.locator("[data-state=interrupted]")).toBeVisible();
  await search.fill("terminal_execute");
  await page.getByLabel("工具状态").selectOption("running");
  await page.waitForTimeout(350);
  await page.screenshot({ path: `${output}/terminal.png` });
  await page.getByLabel("工具状态").selectOption("done");
  await search.fill("filesystem_replace_edit");
  await page.waitForTimeout(350);
  await page.screenshot({ path: `${output}/diff.png` });
  await page.getByRole("button", { name: "对话排版", exact: true }).click();
  await expect(page.locator(".markdown-table-scroll table")).toBeVisible();
  await page.waitForTimeout(350);
  await page.screenshot({ path: `${output}/markdown.png` });
  await page
    .getByRole("button", { name: "重放完整执行过程", exact: true })
    .click();
  await expect(page.locator(".yomni-agent-reasoning")).toBeVisible();
  await expect(
    page.locator(".yomni-tool-execution[data-state=running]"),
  ).toBeVisible({
    timeout: 5000,
  });
  await expect(
    page.locator(".yomni-agent-activity[data-status=complete]"),
  ).toBeVisible({
    timeout: 8000,
  });
  await expect(page.locator(".yomni-agent-activity-toggle")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(page.locator(".yomni-agent-activity-toggle")).toContainText(
    /5(?:\.2)?(?:s|秒)/,
  );
  await page.screenshot({ path: `${output}/process-completed.png` });
  await page.setViewportSize({ width: 900, height: 800 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(errors).toEqual([]);
  console.log(
    "PASS: 39 tools / 44 scenarios, summaries, screenshots, wait→done, error, interruption, Markdown and narrow layout",
  );
} finally {
  await browser.close();
}
