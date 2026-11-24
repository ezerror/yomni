import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { prepareBundledPlugins } from "../../../tools/bundled-plugins.mjs";
async function accountPage(app) {
  await expect
    .poll(
      () =>
        app
          .windows()
          .filter((page) => !page.isClosed() && page.url().endsWith("#account"))
          .length,
      { timeout: 60000 },
    )
    .toBeGreaterThan(0);
  const page = app.windows().find((page) => page.url().endsWith("#account"));
  await expect(page.locator(".account-login-card")).toBeVisible();
  return page;
}
async function setupAdministrator(app, page, input) {
  await page.getByLabel("用户名", { exact: true }).fill(input.username);
  await page
    .getByLabel("显示名称（选填）", { exact: true })
    .fill(input.displayName);
  await page.getByLabel("密码", { exact: true }).fill(input.password);
  await page.getByLabel("确认密码", { exact: true }).fill(input.password);
  await page.getByRole("button", { name: "创建并进入", exact: true }).click();
  await expect
    .poll(
      () =>
        app
          .windows()
          .filter(
            (page) =>
              !page.isClosed() && page.url().endsWith("/renderer/index.html"),
          ).length,
      { timeout: 60000 },
    )
    .toBeGreaterThan(0);
  const workspacePage = app
    .windows()
    .find(
      (page) => !page.isClosed() && page.url().endsWith("/renderer/index.html"),
    );
  await expect(workspacePage.locator(".window-titlebar")).toBeVisible();
  return workspacePage;
}
async function enableDefaultAgent(app, page) {
  await app.evaluate(({ dialog }) => {
    globalThis.fixtureDialog = dialog.showMessageBox;
    dialog.showMessageBox = async (options) =>
      options.message?.includes("Default Agent")
        ? { response: 1, checkboxChecked: false }
        : globalThis.fixtureDialog(options);
  });
  try {
    await page.evaluate(async () => {
      const ticket = await window.yomni.plugins.prepareEnable(
        "yomni.default-agent",
        true,
      );
      await window.yomni.plugins.setEnabled(
        "yomni.default-agent",
        true,
        ticket.value.token,
      );
    });
  } finally {
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = globalThis.fixtureDialog;
      delete globalThis.fixtureDialog;
    });
  }
}
const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const appRoot = join(workspace, "apps/desktop");
process.chdir(appRoot);
const artifacts = join(
  appRoot,
  "artifacts/desktop",
  `assistant-plugin-${Date.now()}`,
);
const data = join(artifacts, "profile");
await mkdir(data, { recursive: true });
const enabled = new Set([
  "yomni.app-assistants",
  "yomni.default-agent",
  "yomni.agents",
  "yomni.filesystem",
  "yomni.file-manager",
  "yomni.interaction",
]);
const config = join(artifacts, "default.yml");
await writeFile(
  config,
  (await readFile(join(appRoot, "config/default.yml"), "utf8")).replace(
    /^(\s+)(yomni\.[\w.-]+): \{ enabled: (?:true|false) \}$/gm,
    (_, space, id) => `${space}${id}: { enabled: ${enabled.has(id)} }`,
  ),
);
const requests = [];
const memoryRequests = [];
let delayNextMemoryRequest = false;
const server = createServer(async (request, response) => {
  let source = "";
  for await (const chunk of request) source += chunk;
  if (request.url === "/v1/models") {
    response.setHeader("Content-Type", "application/json");
    response.end(
      JSON.stringify({ data: [{ id: "fixture-a" }, { id: "fixture-b" }] }),
    );
    return;
  }
  if (request.url !== "/v1/chat/completions") {
    response.writeHead(404).end();
    return;
  }
  const input = JSON.parse(source);
  const memoryRequest = input.messages?.some(
    (message) =>
      message.role === "system" &&
      String(message.content).includes(
        "Return only valid JSON matching the requested schema.",
      ),
  );
  if (memoryRequest) {
    memoryRequests.push(input);
    if (delayNextMemoryRequest) {
      delayNextMemoryRequest = false;
      await new Promise((resolve) => setTimeout(resolve, 7000));
    }
  } else requests.push(input);
  const content = memoryRequest
    ? JSON.stringify({ candidates: [], episodes: [] })
    : "The assistant plugin replied successfully.";
  if (input.stream) {
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.end(
      `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 } })}\n\ndata: [DONE]\n\n`,
    );
  } else {
    response.setHeader("Content-Type", "application/json");
    response.end(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content } }],
        usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 },
      }),
    );
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const plugins = await prepareBundledPlugins();
let application, page;
const errors = [],
  logs = [],
  checks = [];
const record = (message) => {
  checks.push(message);
  console.log(message);
};
async function openSearchedConversation(id, title) {
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "命令面板", exact: true });
  await expect(palette).toBeVisible();
  await palette.getByRole("combobox").fill(title);
  await palette.locator(`[data-command-id="conversation:${id}"]`).click();
  await expect(palette).not.toBeVisible();
}
try {
  application = await electron.launch({
    args: [join(appRoot, "tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      YOMNI_TEST_DATA: data,
      YOMNI_DATA_DIR: data,
      YOMNI_DEFAULT_CONFIG: config,
      YOMNI_PLUGINS_DIR: plugins,
      YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
      ELECTRON_RENDERER_URL: "",
    },
  });
  application.on("window", (value) =>
    value.on("pageerror", (error) => errors.push(error.message)),
  );
  application.process().stdout?.on("data", (value) => logs.push(String(value)));
  application.process().stderr?.on("data", (value) => logs.push(String(value)));
  const login = await accountPage(application);
  page = await setupAdministrator(application, login, {
    username: "assistant-test",
    displayName: "Plugin acceptance",
    password: "Isolated-fixture-2026!",
  });
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type()))
      logs.push(message.text());
  });
  await enableDefaultAgent(application, page);
  const status = await page.evaluate(() => window.yomni.plugins.list(null));
  assert.equal(
    status.plugins.find(
      (plugin) => plugin.manifest.id === "yomni.app-assistants",
    )?.state,
    "active",
    JSON.stringify(
      status.plugins
        .filter((plugin) => plugin.state === "error")
        .map((plugin) => ({
          id: plugin.manifest.id,
          error: plugin.error,
          issues: plugin.issues,
        })),
    ),
  );
  assert.equal(await page.evaluate(() => "assistants" in window.yomni), false);
  record("Ordinary bundled plugin active; no assistant-specific preload API");
  const profile = await page.evaluate(
    async (baseUrl) =>
      window.yomni.models.saveProfile({
        name: "Assistant fixture",
        protocol: "openai-chat",
        baseUrl,
        apiKey: "fixture-key",
        defaultModel: "fixture-a",
        models: ["fixture-a", "fixture-b"],
        enabled: true,
      }),
    `http://127.0.0.1:${server.address().port}/v1`,
  );
  await page.reload();
  await page.getByRole("combobox", { name: "工作模式", exact: true }).click();
  await page.getByRole("option", { name: "伙伴", exact: true }).click();
  await expect(page.locator(".assistant-plugin-content")).toBeVisible();
  await expect(
    page.locator(".assistant-plugin-native .composer textarea"),
  ).toBeEditable();
  await page.screenshot({ path: join(artifacts, "chat-light.png") });
  record("Assistant mode opens with its own sidebar and native chat");
  const scope = { projectId: "independent", locale: "zh-CN" };
  const identities = await page.evaluate(async (scope) => {
    const opened = await window.yomni.plugins.workspaceSlotCall({
      ...scope,
      request: {
        operation: "mount",
        slot: "yomni.app-shell.workspace-modes",
        context: { locale: scope.locale },
      },
    });
    const item = opened.snapshot.contributions.find(
      (item) => item.id === "yomni.app-assistants.workspace-mode",
    );
    const call = async (operation, input) =>
      window.yomni.plugins.workspaceSlotCall({
        ...scope,
        request: {
          operation: "invoke",
          mount: opened.id,
          handle: item.handle,
          command: "yomni.app-assistants.ui",
          input: { operation, ...(input ? { input } : {}) },
        },
      });
    globalThis.assistantTestCall = async (operation, input) => {
      const result = await call(operation, input);
      if (result?.kind !== "operation") return result;
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        const state = await call("operationResult", { id: result.id });
        if (state.status === "succeeded") return state.value;
        if (state.status !== "pending")
          throw new Error(`Memory operation ${state.status}`);
      }
    };
    return globalThis.assistantTestCall("list");
  }, scope);
  const assistant = identities[0];
  await page.evaluate(
    async ({ id, profileId }) =>
      globalThis.assistantTestCall("update", {
        id,
        selection: { profileId, model: "fixture-a", reasoningEffort: "none" },
      }),
    { id: assistant.id, profileId: profile.id },
  );
  await expect(
    page.getByRole("button", { name: "模型与思考设置" }),
  ).toContainText("fixture-a");
  const textbox = page.locator(".assistant-plugin-native .composer textarea");
  await textbox.fill("Hello from an ordinary assistant plugin");
  await textbox.press("Enter");
  await expect(
    page.locator(".assistant-plugin-native .message-row.assistant").last(),
  ).toContainText("replied successfully", { timeout: 45000 });
  await page.getByRole("button", { name: "模型与思考设置" }).click();
  await page.screenshot({ path: join(artifacts, "model-menu.png") });
  await page.locator(".model-menu-row").first().click();
  await page
    .locator(".model-options button")
    .filter({ hasText: "fixture-b" })
    .first()
    .click();
  await textbox.fill("Switching the same chat to model B");
  await textbox.press("Enter");
  await expect(
    page.locator(".assistant-plugin-native .message-row.assistant"),
  ).toHaveCount(2);
  assert.equal(requests.at(-1).model, "fixture-b");
  record("Existing assistant chat can switch model and continue");
  const chats = await page.evaluate(
    (id) => globalThis.assistantTestCall("conversations", { id }),
    assistant.id,
  );
  assert.ok(chats.length >= 1);
  assert.ok(
    chats.every(
      (chat) =>
        chat.hidden && chat.workspaceBinding?.path === assistant.workspacePath,
    ),
  );
  await expect(
    page.locator(".yomni-assistant-conversation").first(),
  ).toBeVisible();
  record(
    "Chat, durable history and own workspace binding work through public contracts",
  );
  const sourceChatA = chats[0];
  const second = await page.evaluate(
    async ({ firstId, profileId }) => {
      await globalThis.assistantTestCall("conversationUpdate", {
        id: firstId,
        patch: { title: "Assistant A source check" },
      });
      return globalThis.assistantTestCall("create", {
        name: "Source assistant B",
        prompt: "You are the source-routing assistant B. Keep this identity.",
        selection: { profileId, model: "fixture-a", reasoningEffort: "none" },
      });
    },
    { firstId: sourceChatA.id, profileId: profile.id },
  );
  await page
    .locator(".yomni-assistant-list-item")
    .filter({ hasText: second.name })
    .click();
  await expect(textbox).toBeEditable();
  await textbox.fill("A message owned by routing assistant B");
  await textbox.press("Enter");
  await expect(
    page.locator(".assistant-plugin-native .message-row.assistant"),
  ).toHaveCount(1);
  const sourceChatB = await page.evaluate(async (id) => {
    const [chat] = await globalThis.assistantTestCall("conversations", { id });
    await globalThis.assistantTestCall("conversationUpdate", {
      id: chat.id,
      patch: { title: "Assistant B source check" },
    });
    return chat;
  }, second.id);
  await textbox.fill("Unsent draft for source B");
  await openSearchedConversation(sourceChatA.id, "Assistant A source check");
  await expect(
    page.locator('.yomni-assistant-list-item[aria-current="page"]'),
  ).toContainText(assistant.name);
  await expect(textbox).toBeEditable();
  await textbox.fill("Unsent draft for source A");
  await openSearchedConversation(sourceChatB.id, "Assistant B source check");
  await expect(
    page.locator('.yomni-assistant-list-item[aria-current="page"]'),
  ).toContainText(second.name);
  await expect(textbox).toHaveValue("Unsent draft for source B");
  await textbox.fill("Continue the same source B conversation");
  await textbox.press("Enter");
  await expect(
    page.locator(".assistant-plugin-native .message-row.assistant"),
  ).toHaveCount(2);
  assert.equal(requests.at(-1).model, "fixture-a");
  assert.ok(
    JSON.stringify(requests.at(-1).messages).includes(
      "source-routing assistant B",
    ),
  );
  await openSearchedConversation(sourceChatA.id, "Assistant A source check");
  await expect(textbox).toHaveValue("Unsent draft for source A");
  await page.waitForTimeout(350);
  await page.screenshot({
    path: join(artifacts, "source-assistant-navigation.png"),
  });
  record(
    "Global search follows assistant ownership, model and unsent drafts across A and B",
  );
  await page.getByRole("combobox", { name: "工作模式", exact: true }).click();
  await page.getByRole("option", { name: "项目", exact: true }).click();
  await expect(page.locator(".assistant-plugin-content")).toHaveCount(0);
  const projectComposer = page.locator(".workspace .composer textarea");
  await expect(projectComposer).toBeEditable();
  await projectComposer.fill("Ordinary project provenance check");
  await projectComposer.press("Enter");
  await expect(
    page.locator(".workspace .message-row.assistant").last(),
  ).toContainText("replied successfully");
  const projectChat = await page.evaluate(async () => {
    const result = await window.yomni.conversations.search(
      ["default", "independent"],
      "Ordinary project provenance check",
    );
    if (!result.ok || !result.value.length)
      throw new Error("Project conversation not found");
    const chat = result.value[0];
    const saved = await window.yomni.conversations.update(chat.id, {
      title: "Project source check",
    });
    if (!saved.ok) throw new Error("Project conversation could not be named");
    return chat;
  });
  await openSearchedConversation(sourceChatA.id, "Assistant A source check");
  await expect(page.locator(".assistant-plugin-content")).toBeVisible();
  await expect(textbox).toHaveValue("Unsent draft for source A");
  await openSearchedConversation(projectChat.id, "Project source check");
  await expect(page.locator(".assistant-plugin-content")).toHaveCount(0);
  await expect(
    page.locator(".workspace .message-row.user").first(),
  ).toContainText("Ordinary project provenance check");
  await expect(projectComposer).toBeEditable();
  await projectComposer.fill("Continue this ordinary project conversation");
  await projectComposer.press("Enter");
  await expect(page.locator(".workspace .message-row.assistant")).toHaveCount(
    2,
  );
  await expect(
    page.locator(".workspace .message-row.assistant").last(),
  ).toContainText("replied successfully");
  assert.equal(
    await page.evaluate(async (id) => {
      const result = await window.yomni.conversations.get(id);
      if (!result.ok) throw new Error("Project conversation unavailable");
      return !!result.value?.executionBinding;
    }, projectChat.id),
    false,
  );
  await page.waitForTimeout(1500);
  await page.screenshot({
    path: join(artifacts, "source-project-navigation.png"),
  });
  await openSearchedConversation(sourceChatA.id, "Assistant A source check");
  await expect(textbox).toHaveValue("Unsent draft for source A");
  await textbox.fill("");
  record(
    "Global search routes project sessions to their source without binding an assistant",
  );
  await page
    .locator(".assistant-plugin-sidebar")
    .getByRole("button", { name: /^新聊天:/ })
    .first()
    .click();
  await expect(textbox).toBeEditable();
  await expect(
    page.locator(".assistant-plugin-native .message-row.user"),
  ).toHaveCount(0);
  await expect(
    page.locator('.yomni-assistant-list-item[aria-current="page"]'),
  ).toContainText(second.name);
  await page
    .locator(".assistant-plugin-sidebar")
    .getByRole("button", { name: `新聊天: ${assistant.name}`, exact: true })
    .click();
  await expect(textbox).toBeEditable();
  await expect(
    page.locator(".assistant-plugin-native .message-row.user"),
  ).toHaveCount(0);
  record("New chat opens without losing the previous chat");
  await page
    .locator(".assistant-plugin-contacts")
    .getByRole("button", { name: `个人档案: ${assistant.name}`, exact: true })
    .click();
  await expect(page.locator(".yomni-assistant-profile")).toBeVisible();
  await expect(
    page
      .locator(".yomni-assistant-profile")
      .getByRole("button", { name: "任务", exact: true }),
  ).toHaveCount(0);
  await page.screenshot({ path: join(artifacts, "profile-light.png") });
  await page
    .locator(".yomni-assistant-profile")
    .getByRole("button", { name: "记忆", exact: true })
    .click();
  await expect(page.locator(".yomni-memory-workspace")).toBeVisible();
  await page.evaluate(async (id) => {
    await globalThis.assistantTestCall("memorySave", {
      id,
      input: {
        text: "A durable plugin memory acceptance record",
        kind: "fact",
      },
    });
    const entries = await globalThis.assistantTestCall("memoryList", { id });
    if (!entries.some((entry) => entry.text.includes("durable plugin")))
      throw new Error("Memory was not persisted");
  }, assistant.id);
  await page.screenshot({ path: join(artifacts, "memory-light.png") });
  record("Profile and embedded memory UI open; independent task entry absent");
  await page.evaluate(
    (id) =>
      globalThis.assistantTestCall("memoryManage", {
        id,
        operation: "settings_save",
        input: { automatic: false, maxRetries: 0 },
      }),
    assistant.id,
  );
  const extract = page.getByRole("button", { name: "立即提炼", exact: true });
  const memoryRequestCount = memoryRequests.length;
  delayNextMemoryRequest = true;
  await extract.click();
  await expect
    .poll(() => memoryRequests.length, { timeout: 15000 })
    .toBeGreaterThan(memoryRequestCount);
  await page.waitForTimeout(5300);
  await expect(extract).toBeDisabled();
  await page.screenshot({ path: join(artifacts, "memory-long-operation.png") });
  await expect(extract).toBeEnabled({ timeout: 25000 });
  await expect(page.locator(".yomni-memory-workspace")).not.toContainText(
    "提炼失败",
  );
  record(
    "Memory extraction exceeding five seconds finishes through a managed task",
  );
  await page.getByRole("button", { name: "账户菜单", exact: true }).click();
  await page.getByRole("menuitem", { name: "外观", exact: true }).hover();
  await page.getByRole("menuitem", { name: "明暗模式", exact: true }).hover();
  await page.getByRole("menuitem", { name: "深色", exact: true }).click();
  await page.waitForFunction(
    () => document.documentElement.dataset.theme === "dark",
  );
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(artifacts, "memory-dark.png") });
  await application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .filter((window) => !window.webContents.getURL().endsWith("#account"))[0]
      .setSize(800, 680),
  );
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(artifacts, "memory-narrow.png") });
  assert.equal(
    await page
      .locator(".assistant-plugin-content")
      .evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
    true,
  );
  record("Dark theme and narrow desktop layout checked");
  await page.getByRole("combobox", { name: "工作模式", exact: true }).click();
  await page.getByRole("option", { name: "项目", exact: true }).click();
  await expect(page.locator(".assistant-plugin-content")).toHaveCount(0);
  await page.getByRole("combobox", { name: "工作模式", exact: true }).click();
  await page.getByRole("option", { name: "伙伴", exact: true }).click();
  await expect(
    page.locator(".assistant-plugin-native .composer textarea"),
  ).toBeEditable();
  record("Project mode round trip retains assistant chats");
  await page.evaluate(() =>
    window.yomni.plugins.setEnabled("yomni.app-assistants", false),
  );
  await expect(page.locator(".assistant-plugin-content")).toHaveCount(0);
  await expect(
    page.getByRole("combobox", { name: "工作模式", exact: true }),
  ).toContainText("项目");
  record(
    "Disabling the ordinary plugin removes the mode and returns to Projects",
  );
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      artifacts,
      checks,
      requests: requests.length,
      memoryRequests: memoryRequests.length,
    }),
  );
} catch (error) {
  if (page && !page.isClosed())
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
  throw error;
} finally {
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify({ checks, errors, logs, requests, memoryRequests }, null, 2),
  );
  await application?.close();
  server.close();
}
