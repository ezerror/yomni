import { expect } from "@playwright/test";
import assert from "node:assert/strict";

export async function openApiSettings(page, screenshotPath) {
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "通用设置", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  if (screenshotPath) await page.screenshot({ path: screenshotPath });
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "模型", exact: true })
    .click();
}

export async function exerciseApiManagement(page, screenshotPath) {
  const original = page.getByRole("article", {
    name: "测试 DeepSeek",
    exact: true,
  });
  await original.locator(".api-more-trigger").click();
  await original
    .locator(".api-more-menu")
    .getByRole("button", { name: "复制", exact: true })
    .click();
  const copy = page.getByRole("article", {
    name: "测试 DeepSeek 副本",
    exact: true,
  });
  await expect(copy).toBeVisible();
  await expect(copy.getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "false",
  );
  await copy.locator(".api-more-trigger").click();
  await copy
    .locator(".api-more-menu")
    .getByRole("button", { name: "编辑", exact: true })
    .click();
  await expect(page.getByLabel("API 密钥", { exact: true })).toHaveValue("");
  await page.getByLabel("配置名称", { exact: true }).fill("备用 API");
  await page.getByRole("button", { name: "保存配置", exact: true }).click();
  const backup = page.getByRole("article", { name: "备用 API", exact: true });
  await expect(backup).toBeVisible();
  await backup.getByRole("switch").click();
  await expect(backup.getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  if (screenshotPath) await page.screenshot({ path: screenshotPath });
  await page.getByLabel("搜索配置、模型或 API 地址").fill("备用");
  await expect(page.locator(".api-profile-card")).toHaveCount(1);
  await page.getByLabel("搜索配置、模型或 API 地址").fill("");
  await backup.locator(".api-more-trigger").click();
  await backup
    .locator(".api-more-menu")
    .getByRole("button", { name: "删除", exact: true })
    .click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "取消", exact: true })
    .click();
  await expect(backup).toBeVisible();
  await backup.locator(".api-more-trigger").click();
  await backup
    .locator(".api-more-menu")
    .getByRole("button", { name: "删除", exact: true })
    .click();
  await page.getByRole("button", { name: "确认删除", exact: true }).click();
  await expect(backup).toHaveCount(0);
  await original.getByRole("switch").click();
  await expect(original.getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "false",
  );
  const result = await page.evaluate(async () => {
    const [profile] = await window.modera.models.listProfiles();
    const draft = await window.modera.conversations
      .create("default")
      .then((result) => result.value);
    try {
      const started = await window.modera.runs.start({
        projectId: "default",
        sessionId: draft.id,
        content: "must not run",
        selection: {
          profileId: profile.id,
          model: profile.defaultModel,
          reasoningEffort: "none",
        },
      });
      return started.ok ? "unexpected success" : started.error.message;
    } catch (error) {
      return String(error);
    }
  });
  assert.match(result, /已禁用/);
  assert.equal(
    (
      await page.evaluate(() =>
        window.modera.conversations
          .list("default")
          .then((result) => result.value),
      )
    ).length,
    0,
  );
  await page.getByRole("button", { name: "返回对话", exact: true }).click();
  // Global selection is retained while its profile is disabled; sending stays gated.
  await expect(page.locator(".selected-model")).toContainText("deepseek-test");
  await expect(
    page.getByRole("button", { name: "发送", exact: true }),
  ).toBeDisabled();
  await openApiSettings(page);
  await original.getByRole("switch").click();
  await expect(original.getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "true",
  );
}
