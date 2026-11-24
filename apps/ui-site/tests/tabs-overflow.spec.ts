import { expect, test } from "@playwright/test";

for (const locale of ["en", "zh"])
  for (const theme of ["light", "dark"])
    test(`dynamic labels remain clickable without false overflow (${locale}, ${theme})`, async ({
      page,
    }, testInfo) => {
      await page.goto(
        `/tests/fixtures/tabs-overflow.html?locale=${locale}&theme=${theme}`,
      );
      const region = page.getByRole("region", { name: "Dynamic labels" });
      const first = region.getByRole("tab", {
        name: locale === "en" ? "Coding" : "编程",
        exact: true,
      });
      const second = region.getByRole("tab", {
        name: locale === "en" ? "Companion" : "伙伴",
        exact: true,
      });
      for (let round = 0; round < 12; round++) {
        await second.click({ timeout: 2000 });
        await expect(second).toHaveAttribute("aria-selected", "true");
        await first.click({ timeout: 2000 });
        await expect(first).toHaveAttribute("aria-selected", "true");
      }
      await page.waitForTimeout(350);
      await expect(region.locator(".yomni-tabs-scroll-button")).toHaveCount(0);
      await first.press("ArrowRight");
      await expect(second).toHaveAttribute("aria-selected", "true");
      await page.screenshot({
        path: testInfo.outputPath("dynamic-labels.png"),
      });
    });

test("real overflow still scrolls, reveals keyboard selection and clears after labels shrink", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 760, height: 700 });
  await page.goto("/tests/fixtures/tabs-overflow.html");
  const region = page.getByRole("region", { name: "Overflowing labels" });
  await expect(
    region.getByRole("button", { name: "Scroll tabs right" }),
  ).toBeVisible();
  await region.getByRole("button", { name: "Scroll tabs right" }).click();
  await expect
    .poll(() =>
      region.locator(".yomni-tabs-scroll").evaluate((el) => el.scrollLeft),
    )
    .toBeGreaterThan(0);
  await region.getByRole("tab", { name: "Document 1", exact: true }).focus();
  await page.keyboard.press("End");
  const last = region.getByRole("tab", { name: "Document 8", exact: true });
  await expect(last).toHaveAttribute("aria-selected", "true");
  await expect(async () => {
    await last.click({ trial: true, timeout: 500 });
  }).toPass();
  await page.screenshot({ path: testInfo.outputPath("real-overflow.png") });
  await page.getByRole("button", { name: "Change labels" }).click();
  await expect(region.locator(".yomni-tabs-scroll-button")).toHaveCount(0);
  await region.getByRole("tab", { name: "Two", exact: true }).click();
  await expect(
    region.getByRole("tab", { name: "Two", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
});
