import { enableDefaultAgent } from "./agent-runtime.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { exerciseApiManagement, openApiSettings } from "./profile-flows.mjs";

const data = await mkdtemp(join(tmpdir(), "modera-desktop-"));
const artifacts = resolve("artifacts/desktop", `chat-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
let modelRequests = 0;
const server = createServer(async (request, response) => {
  if (request.headers.authorization !== "Bearer test-key") {
    response.writeHead(401);
    response.end("Invalid test key");
    return;
  }
  if (request.url === "/v1/models") {
    modelRequests += 1;
    response.setHeader("Content-Type", "application/json");
    response.end(
      JSON.stringify({
        data: [{ id: "deepseek-test" }, { id: "embedding-test" }],
      }),
    );
    return;
  }
  if (request.url === "/v1/chat/completions") {
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const send = (value) =>
      response.write(`data: ${JSON.stringify(value)}\n\n`);
    send({
      choices: [
        {
          delta: {
            reasoning_content: "先确认问题中的两个数字，再计算相加的结果。",
          },
        },
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 800));
    if (response.destroyed) return;
    send({
      choices: [
        { delta: { content: "**1 + 1 = 2**\n\n这是一个简单的加法运算。" } },
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 800));
    if (response.destroyed) return;
    send({
      choices: [],
      usage: {
        prompt_tokens: 120,
        completion_tokens: 24,
        prompt_tokens_details: { cached_tokens: 64 },
        completion_tokens_details: { reasoning_tokens: 16 },
      },
    });
    response.end("data: [DONE]\n\n");
    return;
  }
  response.writeHead(404);
  response.end();
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
let application;
try {
  application = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await application.firstWindow();
  await enableDefaultAgent(application, page);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable();
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("未发送草稿");
  await page.getByRole("button", { name: "新对话", exact: true }).click();
  await page.getByRole("button", { name: "新对话", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toHaveValue("");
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
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("保留草稿");
  await openApiSettings(page, join(artifacts, "settings-general.png"));
  await page.getByRole("button", { name: "添加 AI 服务", exact: true }).click();
  await page.getByLabel("配置名称", { exact: true }).fill("测试 DeepSeek");
  await page.getByLabel("API 地址", { exact: true }).fill(baseUrl);
  await page.getByLabel("API 密钥", { exact: true }).fill("test-key");
  await page
    .getByLabel("手动输入模型 ID", { exact: true })
    .fill("deepseek-test");
  await page.getByRole("button", { name: "添加模型", exact: true }).click();
  await page.getByRole("button", { name: "保存配置", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText(/已安全保存/);
  await expect(page.locator(".api-profile-card")).toHaveCount(1);
  await openApiSettings(page);
  await page.locator(".api-more-trigger").click();
  await page
    .locator(".api-more-menu")
    .getByRole("button", { name: "编辑", exact: true })
    .click();
  await expect(page.getByLabel("API 密钥", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("API 密钥", { exact: true })).toHaveAttribute(
    "type",
    "password",
  );
  await page.getByRole("button", { name: "显示 API 密钥" }).click();
  await expect(page.getByLabel("API 密钥", { exact: true })).toHaveAttribute(
    "type",
    "text",
  );
  await page.getByRole("button", { name: "隐藏 API 密钥" }).click();
  await page.getByRole("button", { name: "从服务获取模型" }).click();
  await expect(page.getByRole("status")).toHaveText(/已获取/);
  assert.equal(modelRequests, 1);
  await page.getByRole("button", { name: "保存配置", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText(/已安全保存/);
  await page.screenshot({ path: join(artifacts, "settings.png") });
  const profiles = await page.evaluate(() =>
    window.modera.models.listProfiles(),
  );
  assert.equal(
    profiles.length,
    1,
    "Saving an edit must not create duplicate profiles",
  );
  assert.ok(
    !(await readFile(join(data, "models.json"), "utf8")).includes("test-key"),
  );
  await exerciseApiManagement(page, join(artifacts, "api-profiles.png"));
  await page.getByRole("button", { name: "返回对话", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toHaveValue("保留草稿");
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
  await page.getByRole("textbox", { name: "消息", exact: true }).fill("1+1");
  await page.evaluate(() => {
    window.__acceptanceMetrics = [];
    window.modera.runs.onEvent((event) => {
      if (event.metrics) window.__acceptanceMetrics.push(event.metrics);
    });
  });
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "停止", exact: true }),
  ).toBeVisible();
  // Live estimates arrive over the run channel; the current UI shows totals after completion.
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__acceptanceMetrics.some(
          (metrics) => metrics.usageSource === "estimate",
        ),
      ),
    )
    .toBe(true);
  await expect(page.locator(".message-row.assistant").first()).toContainText(
    "1 + 1 = 2",
  );
  await expect(
    page.getByRole("button", { name: "发送", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".message-row.assistant")).toHaveCount(1);
  assert.equal(
    (
      await page.evaluate(() =>
        window.modera.conversations
          .list("default")
          .then((result) => result.value),
      )
    ).length,
    1,
  );
  await expect(page.locator(".run-statistics")).toContainText("144");
  await page.locator(".process-toggle").click();
  await page.locator(".thinking-toggle").click();
  await expect(page.locator(".thinking-content")).toContainText("先确认");
  const bubble = await page
    .locator(".message-row.user .message-content")
    .boundingBox();
  assert.ok(bubble.width < 120, "Short user message should fit its content");
  await page.getByRole("button", { name: "模型与思考设置" }).click();
  await expect(page.locator(".model-popover")).toContainText("思考强度");
  await page.screenshot({ path: join(artifacts, "chat.png") });
  await page.keyboard.press("Escape");
  // Cache usage is now an inline statistic, not a separate inspector dialog.
  await expect(
    page.getByLabel("缓存命中 Token", { exact: true }),
  ).toContainText("64");
  assert.ok(
    await page.evaluate(async () => {
      const [summary] = await window.modera.conversations
        .list("default")
        .then((result) => result.value);
      const conversation = await window.modera.conversations
        .get(summary.id)
        .then((result) => result.value);
      return conversation.messages.some(
        (message) =>
          message.metrics?.usageSource === "provider" &&
          message.metrics.usage.inputTokens === 120 &&
          message.metrics.usage.outputTokens === 24,
      );
    }),
  );
  await page.screenshot({ path: join(artifacts, "usage.png") });
  await page.reload();
  await page.locator(".conversation").first().click();
  await expect(page.locator(".run-statistics")).toContainText("144");
  await page.locator(".process-toggle").click();
  await page.locator(".thinking-toggle").click();
  await expect(page.locator(".thinking-content")).toContainText("先确认");
  assert.deepEqual(errors, []);
  await application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].maximize(),
  );
  await page.waitForFunction(() => window.innerWidth > 1500);
  const composer = await page.locator(".composer").boundingBox();
  const conversationWidth = await page
    .locator(".composer")
    .evaluate((element) =>
      parseFloat(
        getComputedStyle(element).getPropertyValue("--conversation-width"),
      ),
    );
  assert.ok(
    Number.isFinite(conversationWidth) &&
      Math.abs(composer.width - conversationWidth) < 2,
    "Maximized composer should respect the configured conversation column width",
  );
  await page.screenshot({ path: join(artifacts, "chat-maximized.png") });
  await application.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.unmaximize();
    window.setSize(1000, 720);
  });
  await page.waitForFunction(() => window.innerWidth <= 1000);
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    true,
  );
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("测试停止");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.locator(".thinking-toggle").last()).toContainText(
    "正在思考",
  );
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(page.locator(".process-stopped")).toContainText("已停止");
  await expect(page.locator(".conversation-turn")).toHaveCount(2);
  const persistedTotals = await page.locator(".run-statistics").textContent();
  // Restart the actual process and verify persisted configuration and counters.
  await application.close();
  application = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      ELECTRON_RENDERER_URL: "",
    },
  });
  const reopened = await application.firstWindow();
  await expect(
    reopened.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable();
  await openApiSettings(reopened);
  await reopened.getByRole("button", { name: "编辑", exact: true }).click();
  await expect(reopened.getByLabel("API 密钥", { exact: true })).toHaveValue(
    "",
  );
  await reopened.getByRole("button", { name: "从服务获取模型" }).click();
  await expect(reopened.getByRole("status")).toHaveText(/已获取/);
  // Exercise the visible model-list failure path without overwriting the good config.
  await reopened.getByLabel("API 密钥", { exact: true }).fill("wrong-test-key");
  await reopened.getByRole("button", { name: "从服务获取模型" }).click();
  await expect(reopened.getByRole("status")).toHaveText(/401/);
  await reopened.getByRole("button", { name: "关闭", exact: true }).click();
  await reopened.locator(".conversation").first().click();
  await expect(reopened.locator(".run-statistics").first()).toHaveText(
    persistedTotals,
  );
  await openApiSettings(reopened);
  await reopened.getByRole("button", { name: "删除", exact: true }).click();
  await reopened.getByRole("button", { name: "确认删除", exact: true }).click();
  await expect(reopened.locator(".api-profile-card")).toHaveCount(0);
  assert.equal(
    (
      await reopened.evaluate(() =>
        window.modera.conversations
          .list("default")
          .then((result) => result.value),
      )
    ).length,
    1,
  );
  await reopened.getByRole("button", { name: "返回对话", exact: true }).click();
  await expect(
    reopened.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable();
  await expect(
    reopened.getByRole("button", { name: "发送", exact: true }),
  ).toBeDisabled();
  console.log(
    "Desktop acceptance passed: settings navigation, API CRUD/enable/duplicate, lazy drafts, first send, restart, streaming, cancellation and usage persistence.",
  );
} catch (error) {
  await writeFile(join(artifacts, "failure.txt"), String(error.stack ?? error));
  if (application)
    await (
      await application.firstWindow()
    )
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
  throw error;
} finally {
  if (application) await application.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await writeFile(
    join(artifacts, "fixture.json"),
    JSON.stringify(
      { data, model: "local controlled fixture, no external model calls" },
      null,
      2,
    ),
  );
  console.log(`Desktop evidence: ${artifacts}`);
}
