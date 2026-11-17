import { test, expect } from "@playwright/test";

test("shared collection gallery is reusable with independent item state", async ({
  page,
}) => {
  await page.goto("/#/components/collection");
  const cards = page.locator(".yomni-catalog-card");
  await expect(cards).toHaveCount(2);
  await cards
    .first()
    .getByRole("button", { name: "安装", exact: true })
    .click();
  await expect(
    cards.first().getByRole("button", { name: "已安装", exact: true }),
  ).toBeVisible();
  await expect(
    cards.last().getByRole("button", { name: "安装", exact: true }),
  ).toBeVisible();
});

test("catalog filters, keyboard details and independent install action", async ({
  page,
}) => {
  await page.goto("/#/sample/plugins");
  await page.getByRole("tab", { name: "发现", exact: true }).click();
  const cards = page.locator(".yomni-catalog-card");
  await expect(cards).toHaveCount(8);
  await page
    .getByRole("textbox", { name: "搜索插件", exact: true })
    .fill("网页");
  await expect(cards).toHaveCount(2);
  await page.getByRole("textbox", { name: "搜索插件", exact: true }).fill("");
  await page
    .getByRole("group", { name: "分类" })
    .getByRole("button", { name: "文件", exact: true })
    .click();
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("文件管理器");
  await page
    .getByRole("group", { name: "分类" })
    .getByRole("button", { name: "全部", exact: true })
    .click();
  const memory = cards.filter({ hasText: "检索和管理项目知识" });
  await memory.getByRole("button", { name: "安装", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.locator(".yomni-catalog-card")).toHaveCount(8);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const open = page.getByRole("button", { name: "文件管理器", exact: true });
  await open.press("Enter");
  await expect(page.locator(".yomni-catalog-card")).toHaveCount(0);
});

test("compact management keeps state and switches in sync", async ({
  page,
}) => {
  await page.goto("/#/sample/plugins");
  const row = page
    .locator(".yomni-manage-item")
    .filter({ hasText: "文件管理器" });
  await expect(row.locator(".yomni-manage-item-status")).toHaveText("已启用");
  await row.getByRole("switch").click();
  await expect(row.locator(".yomni-manage-item-status")).toHaveText("已停用");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("collection layouts fit narrow, light and dark surfaces", async ({
  page,
}, testInfo) => {
  await page.goto("/#/sample/plugins");
  await page.getByRole("tab", { name: "发现", exact: true }).click();
  for (const width of [1440, 760, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    const cards = page.locator(".yomni-catalog-card");
    await expect(cards).toHaveCount(8);
    expect(
      await cards.evaluateAll((elements) =>
        elements.every((el) => el.scrollWidth <= el.clientWidth + 1),
      ),
    ).toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page
    .locator(".sample-surface")
    .first()
    .screenshot({ path: testInfo.outputPath("market-light.png") });
  await page.getByRole("tab", { name: "深色", exact: true }).click();
  await page
    .locator(".sample-surface")
    .first()
    .screenshot({ path: testInfo.outputPath("market-dark.png") });
  await page.getByRole("tab", { name: "已安装", exact: true }).click();
  await page
    .locator(".sample-surface")
    .first()
    .screenshot({ path: testInfo.outputPath("installed-dark.png") });
});
