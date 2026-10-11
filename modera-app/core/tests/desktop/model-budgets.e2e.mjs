import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { openApiSettings } from "./profile-flows.mjs";

const data = await mkdtemp(join(tmpdir(), "df-model-budgets-"));
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  const page = await app.firstWindow();
  await page.evaluate(() =>
    window.modera.models.saveProfile({
      name: "budget fixture",
      protocol: "openai-chat",
      baseUrl: "https://example.test",
      defaultModel: "small",
      models: ["small", "large"],
    }),
  );
  await page.reload();
  await openApiSettings(page);
  const card = page.getByRole("article", {
    name: "budget fixture",
    exact: true,
  });
  await card.locator(".api-more-trigger").click();
  await card
    .locator(".api-more-menu")
    .getByRole("button", { name: "编辑", exact: true })
    .click();
  await page
    .locator(".service-model-expand")
    .filter({ hasText: "small" })
    .click();
  const group = page.getByRole("group", {
    name: "按模型调整预算",
    exact: true,
  });
  await group.getByLabel("上下文估算预算", { exact: true }).fill("24000");
  await group.getByLabel("最大输出 token", { exact: true }).fill("1024");
  await group
    .getByLabel("模型总上下文窗口（token）", { exact: true })
    .fill("32000");
  await page
    .locator(".service-model-expand")
    .filter({ hasText: "large" })
    .click();
  await group.getByLabel("上下文估算预算", { exact: true }).fill("96000");
  await group.getByLabel("最大输出 token", { exact: true }).fill("4096");
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
  await expect(group).toHaveCount(0);
  await card.locator(".api-more-trigger").click();
  await card
    .locator(".api-more-menu")
    .getByRole("button", { name: "编辑", exact: true })
    .click();
  await page
    .locator(".service-model-expand")
    .filter({ hasText: "small" })
    .click();
  await expect(group.getByLabel("最大输出 token", { exact: true })).toHaveValue(
    "1024",
  );
  await expect(
    group.getByLabel("模型总上下文窗口（token）", { exact: true }),
  ).toHaveValue("32000");
  await page
    .locator(".service-model-expand")
    .filter({ hasText: "large" })
    .click();
  await expect(group.getByLabel("上下文估算预算", { exact: true })).toHaveValue(
    "96000",
  );
  await group.getByLabel("最大输出 token", { exact: true }).fill("");
  await group.getByLabel("上下文估算预算", { exact: true }).fill("");
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
  await expect(group).toHaveCount(0);
  const [profile] = await page.evaluate(() =>
    window.modera.models.listProfiles(),
  );
  assert.deepEqual(profile.modelBudgets, {
    small: {
      contextInputBudget: 24000,
      maxOutputTokens: 1024,
      contextWindowTokens: 32000,
    },
  });
  console.log(
    "Per-model budget editing, switching, persistence and reset passed.",
  );
} finally {
  await app?.close();
  await rm(data, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 200,
  });
}
