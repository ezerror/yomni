import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-model-settings-"));
const artifacts = resolve("outputs/model-settings-review");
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
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await page.waitForFunction(() => Boolean(window.modera));
  const saved = await page.evaluate(
    (baseUrl) =>
      window.modera.models.saveProfile({
        name: "Local test service",
        providerId: "deepseek",
        protocol: "openai-chat",
        baseUrl,
        defaultModel: "chat",
        models: ["chat"],
        modelConfigurations: {},
      }),
    baseUrl,
  );
  await page.evaluate(async (baseUrl) => {
    await window.modera.models.saveProfile({
      name: "Second service",
      protocol: "openai-chat",
      baseUrl,
      models: ["chat"],
      defaultModel: "chat",
    });
    await window.modera.models.saveProfile({
      name: "Disabled service",
      protocol: "openai-chat",
      baseUrl,
      models: ["chat"],
      defaultModel: "chat",
      enabled: false,
    });
  }, baseUrl);
  await page.reload();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "模型", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "模型", exact: true }),
  ).toBeVisible();
  const before = await readFile(join(data, "models.json"), "utf8");
  await page.waitForTimeout(1100);
  expect(requests).toEqual([]);
  expect(await readFile(join(data, "models.json"), "utf8")).toBe(before);
  await expect(
    page.locator(".model-catalog-section, .model-default-picker"),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "添加 AI 服务", exact: true }).click();
  await expect(page.locator(".service-model-card")).toHaveCount(0);
  const serviceSelect = page.locator(
    ".service-connection-row .mu-select-trigger",
  );
  await expect(serviceSelect.locator("img.model-brand-icon")).toHaveCount(1);
  await serviceSelect.click();
  await expect(
    page
      .getByRole("option", { name: "DeepSeek", exact: true })
      .locator("img.model-brand-icon"),
  ).toHaveCount(1);
  await page.getByRole("option", { name: "DeepSeek", exact: true }).click();

  await page.getByRole("button", { name: "取消", exact: true }).click();
  async function edit() {
    await page
      .getByRole("article", { name: "Local test service", exact: true })
      .getByRole("button", { name: "编辑", exact: true })
      .click();
    await expect(page.getByRole("dialog")).toBeVisible();
  }
  await edit();
  await expect(page.locator(".service-model-card")).toHaveCount(1);
  await page.locator(".service-secret input").fill("test-only-key");
  await expect(
    page.getByRole("checkbox", { name: "new-chat", exact: true }),
  ).toBeVisible();
  expect(
    await page
      .getByRole("button", { name: "another-chat", exact: true })
      .evaluate((el) => getComputedStyle(el).cursor),
  ).toBe("pointer");
  expect(await readFile(join(data, "models.json"), "utf8")).toBe(before);
  await page.getByRole("checkbox", { name: "new-chat", exact: true }).click();
  await page.getByLabel("显示别名（不改变请求中的模型 ID）").fill("我的新模型");
  await page
    .locator(".service-model-card")
    .filter({
      has: page.getByRole("checkbox", { name: "new-chat", exact: true }),
    })
    .getByRole("button", { name: "测试此模型", exact: true })
    .click();
  await expect(page.getByRole("status")).toContainText("调用成功");
  await page.locator(".service-dialog-body").evaluate((el) => {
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
  await page.screenshot({ path: join(artifacts, "service-editor.png") });
  await expect(page.locator(".service-custom-model input")).toHaveCount(0);
  await page.getByRole("button", { name: "添加模型", exact: true }).click();
  await expect(page.locator(".service-custom-model input")).toBeFocused();
  await page.locator(".service-custom-model input").press("Escape");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.locator(".service-custom-model input")).toHaveCount(0);
  await page.getByRole("button", { name: "添加模型", exact: true }).click();
  await page.locator(".service-custom-model input").fill("manual-retained");
  await page.locator(".service-custom-model input").press("Enter");
  await page
    .getByRole("checkbox", { name: "manual-retained", exact: true })
    .uncheck();
  await expect(
    page.getByRole("checkbox", { name: "manual-retained", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "添加模型", exact: true }).click();
  await page.locator(".service-custom-model input").fill("manual-retained");
  await page.locator(".service-custom-model input").press("Enter");
  await expect(
    page.getByRole("checkbox", { name: "manual-retained", exact: true }),
  ).not.toBeChecked();
  await page
    .getByRole("textbox", { name: "搜索模型名称或 ID" })
    .fill("search-added");
  await page
    .getByRole("button", { name: "添加「search-added」", exact: true })
    .click();
  await expect(
    page.getByRole("checkbox", { name: "search-added", exact: true }),
  ).toBeChecked();
  await page
    .locator('[data-model-id="search-added"]')
    .getByRole("button", { name: /移除|删除/ })
    .click();

  await page.getByRole("button", { name: "保存服务", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const updated = await page.evaluate(
    (id) =>
      window.modera.models
        .listProfiles()
        .then((rows) => rows.find((row) => row.id === id)),
    saved.id,
  );
  expect(updated.availableModels).toContain("manual-retained");
  expect(updated.models).toEqual(["chat", "new-chat"]);
  expect(updated.modelConfigurations["new-chat"].alias).toBe("我的新模型");
  await edit();
  await page.getByRole("button", { name: "高级设置", exact: true }).click();
  await page.locator(".service-headers-editor summary").click();
  await page
    .getByRole("combobox", { name: "请求头名称", exact: true })
    .fill("User-Agent");
  await expect(
    page.getByRole("textbox", { name: "值", exact: true }),
  ).toHaveValue("Modera");
  await page.getByRole("button", { name: "可用变量", exact: true }).click();
  await page
    .locator(".header-variable-popup:popover-open")
    .getByRole("button", { name: /session_id/ })
    .click();
  await expect(
    page.getByRole("textbox", { name: "值", exact: true }),
  ).toHaveValue("Modera{{session_id}}");
  await expect(
    page.getByRole("button", { name: "可用变量", exact: true }).locator("svg"),
  ).toBeVisible();
  await page.getByRole("textbox", { name: "值", exact: true }).press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "User-Agent 值", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("textbox", { name: "User-Agent 值", exact: true })
    .press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page
    .getByRole("combobox", { name: "请求头名称", exact: true })
    .fill("X-Title");
  await page
    .getByRole("combobox", { name: "请求头名称", exact: true })
    .press("Enter");
  await expect(
    page.getByRole("textbox", { name: "值", exact: true }),
  ).toBeFocused();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.screenshot({ path: join(artifacts, "header-editor.png") });
  await page.getByLabel("配置名称", { exact: true }).fill("Discard this edit");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  expect(
    (await page.evaluate(() => window.modera.models.listProfiles()))[0].name,
  ).toBe("Local test service");
  expect(requests).toEqual(["/v1/models", "/v1/chat/completions"]);
  await page.getByRole("button", { name: "返回对话", exact: true }).click();
  await page
    .getByRole("button", { name: "模型与思考设置", exact: true })
    .click();
  await page.locator(".model-menu-row").first().click();
  await expect(
    page.getByRole("button", { name: "chat · Second service", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "chat · Disabled service", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("button", {
      name: "我的新模型 · Local test service",
      exact: true,
    })
    .click();
  await page.reload();
  await expect(page.locator(".selected-model")).toHaveText("我的新模型");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "模型", exact: true })
    .click();
  await page.evaluate(async () => {
    await window.modera.app.setTheme("dark");
    document.documentElement.dataset.theme = "dark";
    document.documentElement.style.colorScheme = "dark";
  });
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1000, 760),
  );
  await edit();
  await page.getByRole("button", { name: "new-chat", exact: true }).click();
  await page.locator(".service-dialog-body").evaluate((el) => {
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
  await page.screenshot({ path: join(artifacts, "service-redesign-dark.png") });
  const details = page.locator(".service-model-details");

  await expect(details.getByText("默认思考等级", { exact: true })).toHaveCount(
    0,
  );
  const effort = details.getByRole("button", { name: "高", exact: true });
  await effort.click();
  await expect(effort).toHaveAttribute("aria-pressed", "false");
  await effort.click();
  await expect(effort).toHaveAttribute("aria-pressed", "true");
  const low = details.getByRole("button", { name: "低", exact: true });
  const medium = details.getByRole("button", { name: "中", exact: true });
  await details.locator(".model-effort-staircase").scrollIntoViewIfNeeded();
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
  const bottomAlignment = await details.evaluate((root) => {
    const control = root
      .querySelector(".model-effort-staircase")
      .getBoundingClientRect();
    const budget = root
      .querySelector(".model-budget-fields .model-parameter-section input")
      .getBoundingClientRect();
    return Math.abs(control.bottom - budget.bottom);
  });
  expect(bottomAlignment).toBeLessThanOrEqual(1);
  const sectionAlignment = await details.evaluate((root) => {
    const rows = root.querySelectorAll(".model-parameter-section");
    return Math.abs(
      rows[0].getBoundingClientRect().top - rows[1].getBoundingClientRect().top,
    );
  });
  expect(sectionAlignment).toBeLessThanOrEqual(1);
  const alignment = await details.evaluate((root) => {
    const alias = root
      .querySelector(".model-detail-fields input")
      .getBoundingClientRect();
    const budget = root
      .querySelector(".service-budget-grid input")
      .getBoundingClientRect();
    return Math.abs(alias.top - budget.top);
  });
  expect(alignment).toBeLessThanOrEqual(1);
  await expect(
    page.getByRole("button", { name: "deepseek-flash", exact: true }),
  ).toHaveCount(0);
  await details.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: join(artifacts, "model-parameters-aligned.png"),
  });
  const overflow = await page
    .locator(".model-service-dialog")
    .evaluate((root) =>
      [
        ...root.querySelectorAll(
          "input, .mu-select-trigger, .service-model-pane",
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
  await page.screenshot({ path: join(artifacts, "models-dark-narrow.png") });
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
      .locator(".model-service-dialog")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await page.screenshot({
    path: join(artifacts, "service-redesign-small.png"),
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(
    await page
      .locator(".service-model-switch")
      .first()
      .evaluate((el) => getComputedStyle(el).transitionDuration),
  ).toBe("0s");
  console.log(JSON.stringify({ ok: true, requests, screenshots: artifacts }));
} finally {
  await app?.close();
  await new Promise((resolve) => server.close(resolve));
}
