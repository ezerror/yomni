import { expect } from "@playwright/test";
import assert from "node:assert/strict";

export async function openApiSettings(page, screenshotPath) {
  if (!(await page.locator(".settings-nav").isVisible())) {
    await page
      .getByRole("button", { name: /^(Account menu|账户菜单)$/ })
      .click();
    await page.getByRole("menuitem", { name: /^(Settings|设置)/ }).click();
  }
  await expect(page.locator(".settings-nav")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  if (screenshotPath) await page.screenshot({ path: screenshotPath });
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "模型与账户", exact: true })
    .click();
}

export const serviceCard = (page, name) =>
  page
    .locator(".api-profile-list .yomni-manage-item")
    .filter({ has: page.getByText(name, { exact: true }) });
export const goToConversations = (page) =>
  page.getByRole("button", { name: /^(Home|主页)$/ }).click();

export async function exerciseApiManagement(page, screenshotPath) {
  const original = serviceCard(page, "测试 DeepSeek");
  await original.getByRole("button", { name: "复制", exact: true }).click();
  const copy = serviceCard(page, "测试 DeepSeek 副本");
  await expect(copy).toBeVisible();
  await expect(copy.getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "false",
  );
  await copy.getByRole("button", { name: "编辑", exact: true }).click();
  await expect(page.getByLabel("API 密钥", { exact: true })).toHaveValue("");
  await page.getByRole("button", { name: "高级设置", exact: true }).click();
  await page.getByLabel("配置名称", { exact: true }).fill("备用 API");
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
  const backup = serviceCard(page, "备用 API");
  await expect(backup).toBeVisible();
  await backup.getByRole("switch").click();
  await expect(backup.getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  if (screenshotPath) await page.screenshot({ path: screenshotPath });
  await page.getByLabel("搜索配置、模型或 API 地址").fill("备用");
  await expect(page.locator(".api-profile-list .yomni-manage-item")).toHaveCount(
    1,
  );
  await page.getByLabel("搜索配置、模型或 API 地址").fill("");
  await backup.getByRole("button", { name: "删除", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "取消", exact: true })
    .click();
  await expect(backup).toBeVisible();
  await backup.getByRole("button", { name: "删除", exact: true }).click();
  await page.getByRole("button", { name: "确认删除", exact: true }).click();
  await expect(backup).toHaveCount(0);
  await original.getByRole("switch").click();
  await expect(original.getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "false",
  );
  const result = await page.evaluate(async () => {
    const [profile] = await globalThis.yomniPlatform.services.call(
      "profiles",
      "list",
      {},
    );
    const draft = await globalThis.yomniPlatform.services.call(
      "workflowWrite",
      "create",
      { args: [undefined] },
    );
    try {
      await globalThis.yomniPlatform.services.call("runsCommands", "start", {
        args: [
          {
            sessionId: draft.id,
            content: "must not run",
            selection: {
              profileId: profile.id,
              model: profile.defaultModel,
              reasoningEffort: "none",
            },
          },
        ],
      });
      return "unexpected success";
    } catch (error) {
      return String(error);
    }
  });
  assert.match(result, /已禁用|disabled/i);
  assert.equal(
    (
      await page.evaluate(() =>
        globalThis.yomniPlatform.services.call("workflowQuery", "list", {
          args: [undefined],
        }),
      )
    ).length,
    0,
  );
  await goToConversations(page);
  // Global selection is retained while its profile is disabled; sending stays gated.
  await expect(
    page.getByRole("button", { name: "发送", exact: true }),
  ).toBeDisabled();
  await openApiSettings(page);
  await original.getByRole("switch").click();
  await expect(original.getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await goToConversations(page);
  await expect(page.locator(".selected-model")).toContainText("deepseek-test");
  await openApiSettings(page);
}
