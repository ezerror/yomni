// Independent preview acceptance; never launches tools or uses the user's browser profile.
import { chromium, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
const output = resolve("artifacts/s05-preview");
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: "msedge", headless: true });
const evidence = [];
try {
  for (const scale of [1, 1.25, 1.5]) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      deviceScaleFactor: scale,
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("http://127.0.0.1:4318");
    await page.getByRole("button", { name: "对话排版", exact: true }).click();
    const toggle = page.locator(".yomni-agent-activity-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(".yomni-agent-activity-body")).toHaveCount(0);
    await page.screenshot({
      path: resolve(output, `collapsed-${scale}.png`),
      fullPage: true,
    });
    await toggle.click();
    await expect(page.locator(".yomni-agent-activity-body")).toContainText(
      "我会先检查页面",
    );
    await page.locator(".yomni-tool-execution-summary").click();
    await expect(page.locator(".yomni-tool-execution")).toHaveCount(1);
    await page.screenshot({
      path: resolve(output, `expanded-${scale}.png`),
      fullPage: true,
    });
    const style = await page
      .locator(".yomni-agent-activity-body .message-content")
      .first()
      .evaluate((el) => {
        const s = getComputedStyle(el);
        return { size: s.fontSize, color: s.color, family: s.fontFamily };
      });
    expect(style.size).toBe(
      await page
        .locator('[data-message-id="final"] .message-content')
        .evaluate((el) => getComputedStyle(el).fontSize),
    );
    await page.getByLabel("过程场景").selectOption("compacting");
    await expect(page.getByRole("status")).toContainText("正在压缩上下文");
    await page.getByLabel("过程场景").selectOption("failed");
    await expect(page.locator(".gallery-message").first()).toContainText(
      "检查页面并总结结果",
    );
    await expect(page.locator(".gallery-message").first()).toContainText(
      "页面未能加载",
    );
    await page.getByLabel("过程场景").selectOption("normal");
    await page.getByRole("button", { name: "重放完整执行过程" }).click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(
      page.locator('.yomni-tool-execution[data-state="running"]'),
    ).toBeVisible({ timeout: 4000 });
    await expect(toggle).toHaveAttribute("aria-expanded", "false", {
      timeout: 7000,
    });
    expect(errors).toEqual([]);
    evidence.push({ scale, style, errors });
    await context.close();
  }
  await writeFile(
    resolve(output, "verification.json"),
    JSON.stringify(evidence, null, 2),
  );
  console.log(
    "PASS: process grouping, compaction, failure, replay and scale checks",
    evidence,
  );
} finally {
  await browser.close();
}
