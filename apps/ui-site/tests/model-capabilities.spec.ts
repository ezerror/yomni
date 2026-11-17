import { expect, test } from "@playwright/test";

test("catalog badges and effort controls fit light, dark and narrow layouts", async ({
  page,
}) => {
  await page.goto("/model-capabilities.html");
  const pro = page.locator('[data-model-id="pro"]');
  await expect(pro).toContainText("推理");
  await expect(pro).toContainText("上下文 1M");
  await expect(
    pro.getByRole("button", { name: "最大", exact: true }),
  ).toBeDisabled();
  await expect(
    pro.getByRole("button", { name: "中", exact: true }),
  ).toHaveCount(0);
  const flash = page.locator('[data-model-id="flash"]');
  for (const label of ["文本", "图片", "音频", "视频", "PDF"])
    await expect(flash).toContainText(label);
  await page.getByRole("button", { name: "选择模型和思考等级" }).click();
  await page.getByRole("button", { name: "思考等级 高" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "最大", exact: true })
    .click();
  await expect(page.getByRole("status", { name: "当前思考强度" })).toHaveText(
    "max",
  );
  const custom = page.locator('[data-model-id="custom"]');
  await custom.locator(".yomni-model-card-title").click();
  const medium = custom.getByRole("button", { name: "中", exact: true });
  await expect(medium).toBeEnabled();
  await medium.click();
  await expect(medium).toHaveAttribute("aria-pressed", "true");
  for (const width of [1000, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ["light", "dark"]) {
      if (theme === "dark")
        await page.getByRole("button", { name: "切换主题" }).click();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: `test-results/model-capabilities-${width}-${theme}.png`,
        fullPage: true,
        animations: "disabled",
      });
      if (theme === "dark")
        await page.getByRole("button", { name: "切换主题" }).click();
    }
  }
});
