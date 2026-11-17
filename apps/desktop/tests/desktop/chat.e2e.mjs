import { appendFileSync } from "node:fs";
import {
  workbenchPage,
  prepareAccount,
  collectServiceEvents,
} from "./native-services.mjs";
import { enableDefaultAgent } from "./agent-runtime.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import {
  exerciseApiManagement,
  openApiSettings,
  serviceCard,
  goToConversations,
} from "./profile-flows.mjs";

const data = await mkdtemp(join(tmpdir(), "yomni-desktop-"));
const artifacts = resolve("artifacts/desktop", `chat-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
let modelRequests = 0,
  completionRequests = 0,
  completedResponses = 0,
  cancelledResponses = 0,
  toolRequests = 0;
const toolResults = [],
  wireRequests = [];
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
    completionRequests++;
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const names = (input.tools ?? []).map((tool) => tool.function.name);
    wireRequests.push({
      toolNames: names,
      messageRoles: input.messages.map((message) => message.role),
    });
    toolResults.push(
      ...input.messages
        .filter((message) => message.role === "tool")
        .map((message) => message.content),
    );
    response.once("close", () => {
      if (!response.writableEnded) cancelledResponses++;
    });
    if (
      completionRequests === 1 &&
      !names.includes("todo_manage") &&
      !names.includes("yomni_tool_call")
    ) {
      response.writeHead(400, { "Content-Type": "application/json" });
      response.end(
        JSON.stringify({
          error: {
            message:
              "Expected the standard tool catalog or TODO tool in the real model request",
          },
        }),
      );
      return;
    }
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const send = (value) =>
      response.write(`data: ${JSON.stringify(value)}\n\n`);
    if (completionRequests === 1) {
      toolRequests++;
      const direct = names.includes("todo_manage");
      send({
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_native_todo",
                  type: "function",
                  function: {
                    name: direct ? "todo_manage" : "yomni_tool_call",
                    arguments: JSON.stringify(
                      direct
                        ? { action: "add", content: "Native acceptance task" }
                        : {
                            tool: "todo_manage",
                            input: {
                              action: "add",
                              content: "Native acceptance task",
                            },
                          },
                    ),
                  },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      });
      response.end("data: [DONE]\n\n");
      return;
    }
    send({
      choices: [
        {
          index: 0,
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
        {
          index: 0,
          delta: { content: "**1 + 1 = 2**\n\n这是一个简单的加法运算。" },
        },
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 800));
    if (response.destroyed) return;
    send({
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: {
        prompt_tokens: 120,
        completion_tokens: 24,
        prompt_tokens_details: { cached_tokens: 64 },
        completion_tokens_details: { reasoning_tokens: 16 },
      },
    });
    completedResponses++;
    response.end("data: [DONE]\n\n");
    return;
  }
  response.writeHead(404);
  response.end();
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
async function closeApplication(application) {
  if (application.process().exitCode !== null) return;
  const exited = new Promise((resolve) =>
    application.process().once("exit", resolve),
  );
  const page = application
    .windows()
    .find((page) => page.url().endsWith("/index.html"));
  if (page)
    void page
      .evaluate(() =>
        globalThis.yomniPlatform.services.call("application", "quit", {}),
      )
      .catch(() => {});
  else
    await application.evaluate(({ app }) => {
      setImmediate(() => app.quit());
    });
  let timer;
  try {
    await Promise.race([
      exited,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Desktop did not quit")),
          20000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
let application;
try {
  application = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      YOMNI_TEST_DATA: data,
      ELECTRON_RENDERER_URL: "",
      YOMNI_STARTUP_PROFILE: "1",
    },
  });
  application
    .process()
    .stdout?.on("data", (chunk) =>
      appendFileSync(join(artifacts, "native.log"), chunk),
    );
  application
    .process()
    .stderr?.on("data", (chunk) =>
      appendFileSync(join(artifacts, "native.log"), chunk),
    );
  const page = await workbenchPage(application);
  await enableDefaultAgent(application, page);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable();
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("未发送草稿");
  await page.locator(".app-sidebar-new:not([data-workbench-id])").click();
  await page.locator(".app-sidebar-new:not([data-workbench-id])").click();
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toHaveValue("");
  assert.equal(
    (
      await page.evaluate(() =>
        globalThis.yomniPlatform.services.call("workflowQuery", "catalog", {
          args: [],
        }),
      )
    ).length,
    0,
  );
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("保留草稿");
  await openApiSettings(page, join(artifacts, "settings-general.png"));
  await page.getByRole("button", { name: "添加 AI 服务", exact: true }).click();
  await page.getByRole("button", { name: "高级设置", exact: true }).click();
  await page.getByLabel("配置名称", { exact: true }).fill("测试 DeepSeek");
  await page.getByLabel("API 地址", { exact: true }).fill(baseUrl);
  await page.getByLabel("API 密钥", { exact: true }).fill("test-key");
  await page.getByRole("button", { name: "添加模型", exact: true }).click();
  await page
    .getByLabel("手动输入模型 ID", { exact: true })
    .fill("deepseek-test");
  await page
    .locator(".service-custom-model")
    .getByRole("button", { name: "添加模型", exact: true })
    .click();
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText(/保存成功/);
  await expect(page.locator(".api-profile-list .yomni-manage-item")).toHaveCount(
    1,
  );
  await openApiSettings(page);
  await serviceCard(page, "测试 DeepSeek")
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
  await page.getByRole("button", { name: "获取列表" }).click();
  await expect(page.getByText(/已获取/).last()).toBeVisible();
  assert.ok(modelRequests >= 1);
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText(/保存成功/);
  await page.screenshot({ path: join(artifacts, "settings.png") });
  const profiles = await page.evaluate(() =>
    globalThis.yomniPlatform.services.call("profiles", "list", {}),
  );
  assert.equal(
    profiles.length,
    1,
    "Saving an edit must not create duplicate profiles",
  );
  assert.ok(!JSON.stringify(profiles).includes("test-key"));
  await exerciseApiManagement(page, join(artifacts, "api-profiles.png"));
  await goToConversations(page);
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toHaveValue("保留草稿");
  assert.equal(
    (
      await page.evaluate(() =>
        globalThis.yomniPlatform.services.call("workflowQuery", "catalog", {
          args: [],
        }),
      )
    ).length,
    0,
  );
  await page.getByRole("textbox", { name: "消息", exact: true }).fill("1+1");
  await collectServiceEvents(
    page,
    "runsQuery",
    "event",
    "__acceptanceMetrics",
    "metrics",
  );
  await page.evaluate(() =>
    globalThis.yomniPlatform.services.call("toolsManagement", "setApprovalMode", {
      mode: "full",
    }),
  );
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
  await expect(
    page
      .locator(".message-row.assistant")
      .filter({ hasText: "1 + 1 = 2" })
      .last(),
  ).toBeVisible({ timeout: 20000 });
  await expect(
    page.getByRole("button", { name: "发送", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".message-row.assistant")).toHaveCount(1);
  assert.equal(toolRequests, 1);
  assert.ok(
    toolResults.some(
      (value) =>
        typeof value === "string" && value.includes("Native acceptance task"),
    ),
    "The real TODO owner result must reach the next model request",
  );
  assert.equal(
    (
      await page.evaluate(() =>
        globalThis.yomniPlatform.services.call("workflowQuery", "catalog", {
          args: [],
        }),
      )
    ).length,
    1,
  );
  await expect(page.locator(".run-statistics.cumulative")).toContainText("144");
  await page.locator(".yomni-agent-activity-toggle").click();
  await page.locator(".yomni-agent-reasoning > button").click();
  await expect(page.locator(".yomni-agent-reasoning-content")).toContainText(
    "先确认",
  );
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
      const [summary] = await globalThis.yomniPlatform.services.call(
        "workflowQuery",
        "catalog",
        { args: [] },
      );
      const conversation = await globalThis.yomniPlatform.services.call(
        "workflowQuery",
        "get",
        { args: [summary.id] },
      );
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
  await expect(page.locator(".run-statistics.cumulative")).toContainText("144");
  await page.locator(".yomni-agent-activity-toggle").click();
  await page.locator(".yomni-agent-reasoning > button").click();
  await expect(page.locator(".yomni-agent-reasoning-content")).toContainText(
    "先确认",
  );
  assert.deepEqual(errors, []);
  await application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((window) => window.webContents.getURL().endsWith("/index.html"))
      .maximize(),
  );
  await page.waitForFunction(() => window.innerWidth > 1500);
  await expect
    .poll(
      async () => {
        const composer = await page.locator(".composer").boundingBox();
        const conversation = await page
          .locator(".message-row.assistant")
          .first()
          .boundingBox();
        return Math.abs(composer.width - conversation.width);
      },
      {
        message: "Maximized composer should align with the conversation column",
      },
    )
    .toBeLessThan(2);
  await page.screenshot({ path: join(artifacts, "chat-maximized.png") });
  await application.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((window) =>
      window.webContents.getURL().endsWith("/index.html"),
    );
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
  await expect(
    page.locator(".yomni-agent-reasoning > button").last(),
  ).toContainText("正在思考");
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(page.locator(".process-stopped")).toContainText("已停止");
  await expect(page.locator(".conversation-turn")).toHaveCount(2);
  const persistedTotals = await page
    .locator(".run-statistics.cumulative")
    .textContent();
  // Restart the actual process and verify persisted configuration and counters.
  await closeApplication(application);
  application = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      YOMNI_TEST_DATA: data,
      ELECTRON_RENDERER_URL: "",
      YOMNI_STARTUP_PROFILE: "1",
    },
  });
  const reopened = await workbenchPage(application);
  await prepareAccount(reopened);
  await expect(
    reopened.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable();
  await openApiSettings(reopened);
  await serviceCard(reopened, "测试 DeepSeek")
    .getByRole("button", { name: "编辑", exact: true })
    .click();
  await expect(reopened.getByLabel("API 密钥", { exact: true })).toHaveValue(
    "",
  );
  await reopened.getByRole("button", { name: "获取列表" }).click();
  await expect(reopened.getByText(/已获取/).last()).toBeVisible();
  // Exercise the visible model-list failure path without overwriting the good config.
  await reopened.getByLabel("API 密钥", { exact: true }).fill("wrong-test-key");
  await reopened.getByRole("button", { name: "获取列表" }).click();
  await expect(reopened.getByText(/401/).last()).toBeVisible();
  await reopened.getByRole("button", { name: "取消", exact: true }).click();
  await goToConversations(reopened);
  await reopened.locator(".conversation").first().click();
  await expect(
    reopened.locator(".run-statistics.cumulative").first(),
  ).toHaveText(persistedTotals);
  await openApiSettings(reopened);
  await reopened.getByRole("button", { name: "删除", exact: true }).click();
  await reopened.getByRole("button", { name: "确认删除", exact: true }).click();
  await expect(
    reopened.locator(".api-profile-list .yomni-manage-item"),
  ).toHaveCount(0);
  assert.equal(
    (
      await reopened.evaluate(() =>
        globalThis.yomniPlatform.services.call("workflowQuery", "catalog", {
          args: [],
        }),
      )
    ).length,
    1,
  );
  await goToConversations(reopened);
  await expect(
    reopened.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable();
  await expect(
    reopened.getByRole("button", { name: "发送", exact: true }),
  ).toBeDisabled();
  console.log(
    "Desktop acceptance passed: settings navigation, API CRUD/enable/duplicate, lazy drafts, first send, real TODO tool execution, restart, streaming, cancellation and usage persistence.",
  );
} catch (error) {
  await writeFile(join(artifacts, "failure.txt"), String(error.stack ?? error));
  if (application) {
    await writeFile(
      join(artifacts, "windows.json"),
      JSON.stringify(
        application.windows().map((page) => page.url()),
        null,
        2,
      ),
    );
    const visible = application.windows()[0];
    if (visible) {
      await writeFile(
        join(artifacts, "interaction.json"),
        JSON.stringify(
          await visible.evaluate(() => ({
            timings: performance
              .getEntriesByType("mark")
              .map((entry) => ({ name: entry.name, detail: entry.detail })),
            inputs: Array.from(document.querySelectorAll("textarea")).map(
              (node) => ({ value: node.value, disabled: node.disabled }),
            ),
            alerts: Array.from(document.querySelectorAll('[role="alert"]')).map(
              (node) => node.textContent,
            ),
            buttons: Array.from(document.querySelectorAll(".send-button")).map(
              (node) => ({
                label: node.getAttribute("aria-label"),
                disabled: node.disabled,
              }),
            ),
          })),
          null,
          2,
        ),
      );
      await writeFile(
        join(artifacts, "page.txt"),
        await visible
          .locator("body")
          .innerText()
          .catch(() => ""),
      );
      await visible
        .screenshot({ path: join(artifacts, "failure.png") })
        .catch(() => {});
    }
  }
  throw error;
} finally {
  if (application) await closeApplication(application);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await writeFile(
    join(artifacts, "fixture.json"),
    JSON.stringify(
      {
        data,
        model: "local controlled fixture, no external model calls",
        modelRequests,
        completionRequests,
        completedResponses,
        cancelledResponses,
        toolRequests,
        toolResults,
        wireRequests,
      },
      null,
      2,
    ),
  );
  console.log(`Desktop evidence: ${artifacts}`);
}
