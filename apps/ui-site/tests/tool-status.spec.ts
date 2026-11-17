import { test, expect } from "@playwright/test";

test("tool nodes keep status colors, running feedback and reduced motion", async ({ page }) => {
  await page.goto("/#/components/tools/filesystem_read");
  const node = page.locator(".tools-fixture-preview .yomni-tool-execution");
  for (const [label, state, color] of [
    ["等待执行", "pending", "rgb(119, 125, 135)"],
    ["持续等待", "running", "rgb(59, 130, 246)"],
    ["执行失败", "failed", "rgb(239, 68, 68)"],
    ["已中断", "interrupted", "rgb(217, 119, 6)"],
    ["已完成", "done", "rgb(34, 197, 94)"],
  ]) {
    await page.getByRole("combobox", { name: "执行状态", exact: true }).click();
    await page.getByRole("option", { name: label, exact: true }).click();
    await expect(node).toHaveAttribute("data-state", state);
    const dot = node.locator(".yomni-tool-execution-dot");
    if (state !== "pending") await expect(dot).toHaveCSS("background-color", color);
    else {
      await expect(dot).toHaveCSS("opacity", "0.5");
      await expect(node.locator(".yomni-tool-execution-body")).toHaveText("等待执行");
    }
    if (state === "running") {
      await expect(dot).toHaveCSS("animation-name", "yomni-node-pulse");
      await expect(node.locator(".yomni-tool-execution-running")).toBeVisible();
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect(dot).toHaveCSS("animation-name", "none");
      await expect(node.locator(".yomni-tool-execution-running")).toHaveCSS("animation-name", "none");
      await page.emulateMedia({ reducedMotion: "no-preference" });
    }
  }
});
