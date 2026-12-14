import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { accountPage, setupAdministrator } from "./account-pages.mjs";

const data = await mkdtemp(join(tmpdir(), "yomni-model-settings-"));
const artifacts = resolve("artifacts/desktop/model-settings");
await mkdir(artifacts, { recursive: true });
const requests = [];
const server = createServer((req, res) => {
  requests.push(req.url);
  res.setHeader("Content-Type", "application/json");
  res.end(
    JSON.stringify(
      req.url.endsWith("/models")
        ? { data: [{ id: "new-chat" }, { id: "another-chat" }] }
        : { choices: [{ message: { role: "assistant", content: "OK" } }] },
    ),
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
async function capture(page, name) {
  await page.waitForTimeout(450);
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations !== Infinity)
        .map((a) => a.finished),
    ),
  );
  await page.screenshot({ path: join(artifacts, name) });
}
let app;
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: { ...process.env, YOMNI_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  const page = await setupAdministrator(app, await accountPage(app), {
    username: "owner",
    password: "owner-password-123",
  });
  page.setDefaultTimeout(15000);
  await page.waitForFunction(() => Boolean(window.yomni));
  const saved = await page.evaluate(
    (baseUrl) =>
      window.yomni.models.saveProfile({
        name: "Local test service",
        providerId: "deepseek",
        protocol: "openai-chat",
        baseUrl,
        defaultModel: "chat",
        models: ["chat"],
        availableModels: ["chat", "text-embedding-legacy"],
        modelConfigurations: {},
      }),
    baseUrl,
  );
  await page.evaluate(async (baseUrl) => {
    await window.yomni.models.saveProfile({
      name: "Second service",
      protocol: "openai-chat",
      baseUrl,
      models: ["chat"],
      defaultModel: "chat",
    });
    await window.yomni.models.saveProfile({
      name: "Disabled service",
      protocol: "openai-chat",
      baseUrl,
      models: ["chat"],
      defaultModel: "chat",
      enabled: false,
    });
  }, baseUrl);
  await page.reload();
  await page.getByRole("button", { name: "账户菜单", exact: true }).click();
  await page.getByRole("menuitem", { name: /设置/ }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "模型与账户", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "模型", exact: true }),
  ).toBeVisible();
  const readProfile = () =>
    page.evaluate(
      (id) =>
        window.yomni.models
          .listProfiles()
          .then((rows) => rows.find((row) => row.id === id)),
      saved.id,
    );
  const before = await readProfile();
  await page.waitForTimeout(1100);
  expect(requests).toEqual([]);
  expect(await readProfile()).toEqual(before);
  await capture(page, "chat-services-light.png");
  await expect(
    page.locator(".model-catalog-section, .model-default-picker"),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "添加 AI 服务", exact: true }).click();
  await expect(page.locator(".yomni-model-card")).toHaveCount(0);
  const serviceSelect = page.getByRole("combobox", {
    name: "服务",
    exact: true,
  });
  await expect(serviceSelect.locator("img.yomni-model-brand-icon")).toHaveCount(1);
  await serviceSelect.click();
  await expect(
    page
      .getByRole("option", { name: "DeepSeek", exact: true })
      .locator("img.yomni-model-brand-icon"),
  ).toHaveCount(1);
  await capture(page, "chat-provider-menu-light.png");
  await page.getByRole("option", { name: "DeepSeek", exact: true }).click();

  await page.getByRole("button", { name: "取消", exact: true }).click();
  async function edit() {
    await page
      .locator(".api-profile-list .yomni-manage-item")
      .filter({ hasText: "Local test service" })
      .getByRole("button", { name: "编辑", exact: true })
      .click();
    await expect(page.getByRole("dialog", { name: /AI 服务/ })).toBeVisible();
  }
  await edit();
  await expect(page.locator(".yomni-model-card")).toHaveCount(2);
  await page.getByLabel("API 密钥", { exact: true }).fill("test-only-key");
  await expect(
    page.getByRole("switch", { name: "new-chat", exact: true }),
  ).toBeVisible();
  await expect(
    page.locator('[data-model-id="text-embedding-legacy"]'),
  ).toHaveCount(0);
  expect(
    await page
      .locator('[data-model-id="another-chat"] .yomni-model-card-title')
      .evaluate((el) => getComputedStyle(el).cursor),
  ).toBe("pointer");
  expect(await readProfile()).toEqual(before);
  await page.getByRole("switch", { name: "new-chat", exact: true }).click();
  await page.getByLabel("显示别名（不改变请求中的模型 ID）").fill("我的新模型");
  await page
    .locator(".yomni-model-card")
    .filter({
      has: page.getByRole("switch", { name: "new-chat", exact: true }),
    })
    .getByRole("button", { name: "测试此模型", exact: true })
    .click();
  await expect(page.getByRole("status")).toContainText("调用成功");
  await page.locator(".yomni-dialog-body").evaluate((el) => {
    el.scrollTop = 0;
  });
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations !== Infinity)
        .map((a) => a.finished),
    ),
  );
  await capture(page, "service-editor.png");
  await expect(page.locator(".service-custom-model input")).toHaveCount(0);
  await page.getByRole("button", { name: "添加模型", exact: true }).click();
  await expect(page.locator(".service-custom-model input")).toBeFocused();
  await page.locator(".service-custom-model input").press("Escape");
  await expect(page.getByRole("dialog", { name: /AI 服务/ })).toBeVisible();
  await expect(page.locator(".service-custom-model input")).toHaveCount(0);
  await page.getByRole("button", { name: "添加模型", exact: true }).click();
  await page.locator(".service-custom-model input").fill("manual-retained");
  await page.locator(".service-custom-model input").press("Enter");
  await page
    .getByRole("switch", { name: "manual-retained", exact: true })
    .uncheck();
  await expect(
    page.getByRole("switch", { name: "manual-retained", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "添加模型", exact: true }).click();
  await page.locator(".service-custom-model input").fill("manual-retained");
  await page.locator(".service-custom-model input").press("Enter");
  await expect(
    page.getByRole("switch", { name: "manual-retained", exact: true }),
  ).not.toBeChecked();
  await page
    .getByRole("textbox", { name: "搜索模型名称或 ID" })
    .fill("search-added");
  await page
    .getByRole("button", { name: "添加「search-added」", exact: true })
    .click();
  await expect(
    page.getByRole("switch", { name: "search-added", exact: true }),
  ).toBeChecked();
  await page
    .locator('[data-model-id="search-added"]')
    .getByRole("button", { name: /移除|删除/ })
    .click();

  await page.getByRole("button", { name: "获取列表", exact: true }).click();
  await expect(
    page.getByRole("switch", { name: "manual-retained", exact: true }),
  ).not.toBeChecked();
  await page.getByRole("switch", { name: "new-chat", exact: true }).click();
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
  await expect(page.getByRole("dialog", { name: /AI 服务/ })).toHaveCount(0);
  const updated = await page.evaluate(
    (id) =>
      window.yomni.models
        .listProfiles()
        .then((rows) => rows.find((row) => row.id === id)),
    saved.id,
  );
  expect(updated.availableModels).toContain("manual-retained");
  expect(updated.models).toEqual(["chat"]);
  expect(updated.manualModels).toEqual(["manual-retained"]);
  expect(updated.availableModels).not.toContain("text-embedding-legacy");
  expect(updated.modelConfigurations["new-chat"].alias).toBe("我的新模型");
  await edit();
  await expect(
    page.getByRole("switch", { name: "new-chat", exact: true }),
  ).not.toBeChecked();
  await page.getByRole("switch", { name: "new-chat", exact: true }).click();
  await expect(
    page.getByLabel("显示别名（不改变请求中的模型 ID）"),
  ).toHaveValue("我的新模型");
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
  await expect(page.getByRole("dialog", { name: /AI 服务/ })).toHaveCount(0);
  expect((await readProfile()).models).toEqual(["chat", "new-chat"]);
  await edit();
  await page.getByRole("button", { name: "高级设置", exact: true }).click();
  await page.locator(".service-headers-editor summary").click();
  await page
    .getByRole("combobox", { name: "请求头名称", exact: true })
    .fill("User-Agent");
  await expect(
    page.getByRole("textbox", { name: "值", exact: true }),
  ).toHaveValue("Yomni");
  await page.getByRole("textbox", { name: "值", exact: true }).focus();
  await page.getByRole("textbox", { name: "值", exact: true }).press("End");
  await page.getByRole("button", { name: "可用变量", exact: true }).click();
  await expect
    .poll(() =>
      page.locator(".yomni-variable-popover").evaluate((popover) => {
        const rect = popover.getBoundingClientRect();
        return (
          rect.left >= 0 &&
          rect.top >= 0 &&
          rect.right <= innerWidth &&
          rect.bottom <= innerHeight
        );
      }),
    )
    .toBe(true);
  await capture(page, "chat-header-variables-light.png");
  await page
    .locator(".yomni-variable-popover")
    .getByRole("button", { name: /session_id/ })
    .click();
  await expect(
    page.getByRole("textbox", { name: "值", exact: true }),
  ).toHaveValue("Yomni{{session_id}}");
  await expect(
    page.getByRole("button", { name: "可用变量", exact: true }).locator("svg"),
  ).toBeVisible();
  await page.getByRole("textbox", { name: "值", exact: true }).press("Enter");
  await expect(page.getByRole("dialog", { name: /AI 服务/ })).toBeVisible();
  await page.getByRole("button", { name: "添加请求头", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "User-Agent 值", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("textbox", { name: "User-Agent 值", exact: true })
    .press("Enter");
  await expect(page.getByRole("dialog", { name: /AI 服务/ })).toBeVisible();
  await page
    .getByRole("combobox", { name: "请求头名称", exact: true })
    .fill("X-Title");
  await page
    .getByRole("combobox", { name: "请求头名称", exact: true })
    .press("Enter");

  await expect(page.getByRole("dialog", { name: /AI 服务/ })).toBeVisible();
  await capture(page, "header-editor.png");
  await page.getByLabel("配置名称", { exact: true }).fill("Discard this edit");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  expect(
    (await page.evaluate(() => window.yomni.models.listProfiles()))[0].name,
  ).toBe("Local test service");
  expect(requests).toEqual([
    "/v1/models",
    "/v1/chat/completions",
    "/v1/models",
  ]);
  await page.evaluate(async () => {
    await window.yomni.app.setTheme("dark");
    document.documentElement.dataset.theme = "dark";
    document.documentElement.style.colorScheme = "dark";
  });
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1000, 760),
  );
  await capture(page, "chat-services-dark.png");
  await edit();
  await page.locator('[data-model-id="new-chat"] .yomni-model-card-title').click();
  await page.locator(".yomni-dialog-body").evaluate((el) => {
    el.scrollTop = 0;
  });
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations !== Infinity)
        .map((a) => a.finished),
    ),
  );
  await capture(page, "service-redesign-dark.png");
  const details = page.locator(".yomni-model-card-details");

  await expect(
    details.getByRole("combobox", { name: "默认思考强度", exact: true }),
  ).toBeVisible();
  const effort = details.getByRole("button", { name: "高", exact: true });
  await effort.click();
  await expect(effort).toHaveAttribute("aria-pressed", "false");
  await effort.click();
  await expect(effort).toHaveAttribute("aria-pressed", "true");
  const low = details.getByRole("button", { name: "低", exact: true });
  const medium = details.getByRole("button", { name: "中", exact: true });
  await details.locator(".yomni-reasoning-effort").scrollIntoViewIfNeeded();
  const start = await low.boundingBox();
  const end = await effort.boundingBox();
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, {
    steps: 20,
  });
  await page.mouse.up();
  for (const item of [low, medium, effort])
    await expect(item).toHaveAttribute("aria-pressed", "false");
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, {
    steps: 20,
  });
  await page.mouse.up();
  for (const item of [low, medium, effort])
    await expect(item).toHaveAttribute("aria-pressed", "true");
  await low.focus();
  await low.press("Space");
  await expect(low).toHaveAttribute("aria-pressed", "false");
  await low.press("Space");
  await expect(low).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByRole("button", { name: "deepseek-flash", exact: true }),
  ).toHaveCount(0);
  await details.scrollIntoViewIfNeeded();
  await capture(page, "model-parameters-aligned.png");
  const overflow = await page
    .locator(".model-service-ui-dialog")
    .evaluate((root) =>
      [
        ...root.querySelectorAll(
          "input, .yomni-select-trigger, .service-model-pane",
        ),
      ].some((el) => {
        const r = el.getBoundingClientRect();
        const outer = root.getBoundingClientRect();
        return (
          r.width > 0 && (r.right > outer.right + 1 || r.left < outer.left - 1)
        );
      }),
    );
  expect(overflow).toBe(false);
  await page.getByRole("button", { name: "高级设置", exact: true }).click();
  await page.getByLabel("API 地址", { exact: true }).fill("not-a-url");
  await page.getByRole("button", { name: "获取列表", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("服务地址无效");
  await expect(page.getByRole("alert")).not.toContainText("remote method");
  await capture(page, "models-dark-narrow.png");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "高级设置", exact: true }).click();
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setMinimumSize(600, 500);
    win.setSize(700, 650);
  });
  await page.getByRole("button", { name: "添加模型", exact: true }).click();
  await page.locator(".service-custom-model input").scrollIntoViewIfNeeded();
  await expect(page.locator(".service-custom-model input")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "保存服务", exact: true }),
  ).toBeVisible();
  expect(
    await page
      .locator(".model-service-ui-dialog")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await capture(page, "service-redesign-small.png");
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(
    await page
      .locator(".yomni-switch")
      .first()
      .evaluate((el) =>
        Math.max(
          ...getComputedStyle(el)
            .transitionDuration.split(",")
            .map((value) => parseFloat(value)),
        ),
      ),
  ).toBeLessThanOrEqual(0.001);
  await page.locator(".service-custom-model input").press("Escape");
  await expect(page.getByRole("dialog", { name: /AI 服务/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: /AI 服务/ })).toHaveCount(0);
  console.log(JSON.stringify({ ok: true, requests, screenshots: artifacts }));
} finally {
  await app?.close();
  await new Promise((resolve) => server.close(resolve));
}
