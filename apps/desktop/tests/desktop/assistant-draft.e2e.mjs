import { _electron as electron, expect } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import {
  workbenchPage,
  nativeServiceCall,
  nativeContributionCall,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";
const workspace = fileURLToPath(new URL("../../../../", import.meta.url));
const appRoot = join(workspace, "apps/desktop");
const artifacts = join(
  appRoot,
  "artifacts/desktop",
  "assistant-draft-" + Date.now(),
);
const data = join(artifacts, "profile");
await mkdir(data, { recursive: true });
const plugins = await prepareBundledPlugins();
const config = join(artifacts, "default.yml");
await writeFile(
  config,
  (await readFile(join(appRoot, "config/default.yml"), "utf8")).replace(
    "yomni.user-accounts: { enabled: true }",
    "yomni.user-accounts: { enabled: false }",
  ),
);
const bootstrap = join(artifacts, "bootstrap.mjs");
await writeFile(
  bootstrap,
  "import {app} from 'electron';\napp.setPath('userData'," +
    JSON.stringify(data) +
    ");\nawait import(" +
    JSON.stringify(pathToFileURL(join(appRoot, "out/main/index.js")).href) +
    ");\n",
);
const env = {
  ...process.env,
  YOMNI_DATA_DIR: data,
  YOMNI_DEFAULT_CONFIG: config,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.YOMNI_DEV_BRIDGE_DIR;
delete env.YOMNI_CONFIG;

import { createServer } from "node:http";
const requests = [];
const server = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  if (req.method === "GET") {
    res.end(JSON.stringify({ data: [{ id: "fixture" }] }));
    return;
  }
  requests.push(JSON.parse(raw));
  if (requests.length === 1)
    await new Promise((done) => setTimeout(done, 1500));
  res.setHeader("Content-Type", "text/event-stream");
  res.end(
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "DRAFT_OK" } }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let application, page;
const errors = [],
  logs = [],
  checks = [];
const record = (v) => {
  checks.push(v);
  console.log(v);
};
try {
  application = await electron.launch({
    args: [bootstrap],
    cwd: appRoot,
    env,
    timeout: 60000,
  });
  application.process().stderr?.on("data", (v) => logs.push(String(v)));
  page = await workbenchPage(application);
  page.setDefaultTimeout(20000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) {
      logs.push(message.text());
    }
  });
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await nativeServiceCall(page, "appearance", "setMode", { mode: "light" });
  await page.reload();
  const call = (alias, method, input = {}) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  const profile = await call("modelOperations", "save", {
    name: "Draft fixture",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: "fixture",
    defaultModel: "fixture",
    models: ["fixture"],
    enabled: true,
  });
  await call("modelOperations", "setDefault", {
    selection: {
      profileId: profile.id,
      model: "fixture",
      reasoningEffort: "none",
    },
  });
  await page
    .locator(".workspace-mode-switch")
    .filter({ visible: true })
    .first()
    .getByRole("tab", { name: "伙伴", exact: true })
    .click();
  const textbox = page.locator(".assistant-plugin-native .composer textarea");
  await expect(textbox).toBeEditable();
  const assistantHeader = page.locator(".assistant-controls");
  await expect(assistantHeader.getByRole("button")).toHaveCount(2);
  await expect(
    assistantHeader.getByRole("button", { name: "概览", exact: true }),
  ).toHaveText("");
  await expect(assistantHeader.locator('[data-icon="id-card"]')).toHaveCount(1);
  const team = assistantHeader.getByRole("button", {
    name: "团队",
    exact: true,
  });
  await team.focus();
  await team.press("Enter");
  const profilePanel = page.locator(".yomni-assistant-profile");
  await expect(
    profilePanel.getByRole("heading", { name: "子智能体", exact: true }),
  ).toBeVisible();
  await profilePanel
    .getByRole("button", { name: "返回聊天", exact: true })
    .click();
  await expect(textbox).toBeEditable();
  const welcome = page.locator(
    ".assistant-plugin-native .yomni-conversation-welcome",
  );
  await expect(welcome.locator("h2")).toHaveCount(0);
  await expect(welcome.locator("button")).toHaveCount(0);
  const list = () => call("workflowQuery", "list", { args: [] });
  assert.equal((await list()).length, 0);
  const fresh = page.getByText("新对话", { exact: true }).first();
  for (let i = 0; i < 3; i++) {
    await fresh.click();
    await expect(textbox).toBeEditable();
  }
  assert.equal((await list()).length, 0);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(artifacts, "draft-light.png") });
  record(
    "Initial entry and repeated global new chat create no persisted sessions; welcome title/actions absent",
  );
  await textbox.fill("First assistant draft message");
  await textbox.press("Enter");
  await expect(
    page
      .locator(".yomni-assistant-conversations .conversation-activity.running")
      .first(),
  ).toBeVisible();
  await expect(
    page.locator(".assistant-plugin-native .message-row.assistant").last(),
  ).toContainText("DRAFT_OK", { timeout: 45000 });
  const chats = await list();
  assert.equal(chats.length, 1);
  assert.equal(chats[0].hidden, true);
  assert.ok(chats[0].workspaceBinding?.path);
  await expect(
    page.locator(".assistant-plugin-native .plugin-header-slot"),
  ).toHaveCount(0);
  record(
    "First send creates exactly one hidden assistant conversation with its workspace binding",
  );
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(artifacts, "conversation.png") });
  await fresh.click();
  await expect(welcome).toBeVisible();
  assert.equal((await list()).length, 1);
  await page
    .locator(".yomni-assistant-conversations [data-sidebar-session]")
    .first()
    .click();
  await expect(
    page.locator(".assistant-plugin-native .message-row.user"),
  ).toContainText("First assistant draft message");
  const localNew = page
    .locator(".yomni-assistant-list")
    .getByRole("button", { name: /新聊天:/ });
  await localNew.first().click();
  await expect(welcome).toBeVisible();
  await expect(textbox).toBeEditable();
  assert.equal((await list()).length, 1);
  await textbox.fill("Second assistant draft message");
  await textbox.press("Enter");
  await expect(
    page.locator(".assistant-plugin-native .message-row.assistant").last(),
  ).toContainText("DRAFT_OK");
  assert.equal((await list()).length, 2);
  const firstId = chats[0].id;
  const secondId = (await list()).find((chat) => chat.id !== firstId).id;
  const row = (id) =>
    page.locator(
      `.yomni-assistant-conversations [data-sidebar-session="${id}"]`,
    );
  const group = page
    .locator(".yomni-assistant-contact")
    .filter({ hasText: "My companion" })
    .first();
  const action = async (id, name) => {
    await row(id).click({ button: "right" });
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  const groupAction = async (name) => {
    await group
      .getByRole("button", { name: "伙伴操作: My assistant", exact: true })
      .click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  await action(firstId, "重命名");
  await page
    .locator(".conversation-inline-edit input")
    .fill("Renamed assistant chat");
  await page.locator(".conversation-inline-edit input").press("Enter");
  await expect(row(firstId)).toContainText("Renamed assistant chat");
  await action(firstId, "置顶");
  await expect
    .poll(async () => (await list()).find((chat) => chat.id === firstId).pinned)
    .toBe(true);
  await expect(group.locator("[data-sidebar-session]").first()).toHaveAttribute(
    "data-sidebar-session",
    firstId,
  );
  await action(firstId, "标记为未读");
  await expect(
    row(firstId).locator("..").locator(".conversation-unread-marker"),
  ).toBeVisible();
  await action(firstId, "标记为已读");
  await expect(
    row(firstId).locator("..").locator(".conversation-unread-marker"),
  ).toHaveCount(0);
  await row(firstId).click({ button: "right" });
  await page.waitForTimeout(250);
  await page.screenshot({
    path: join(artifacts, "conversation-menu-light.png"),
  });
  await page.keyboard.press("Escape");
  await group
    .getByRole("button", { name: "收起对话: My assistant", exact: true })
    .click();
  await expect(row(firstId)).toHaveCount(0);
  await expect(
    page.locator(".assistant-plugin-native .message-row.user"),
  ).toContainText("Second assistant draft message");
  await group
    .getByRole("button", { name: "展开对话: My assistant", exact: true })
    .click();
  await expect(row(firstId)).toBeVisible();
  await action(firstId, "归档");
  await expect(row(firstId)).toHaveCount(0);
  await groupAction("已归档对话");
  await expect(row(firstId)).toBeVisible();
  await action(firstId, "取消归档");
  await expect
    .poll(
      async () => (await list()).find((chat) => chat.id === firstId).archived,
    )
    .toBe(false);
  await groupAction("当前对话");
  await expect(row(firstId)).toBeVisible();
  record(
    "Shared row right-click rename, pin order, collapse without navigation, archive and restore passed",
  );
  await fresh.click();
  await textbox.fill("Unsent draft belonging to A");
  await page.locator(".yomni-assistant-list-heading button").click();
  const create = page.locator(".yomni-assistant-settings-dialog");
  await create.getByLabel("名称", { exact: true }).fill("Assistant B");
  await create.getByRole("button", { name: "保存", exact: true }).click();
  await expect(create).not.toBeVisible();
  await expect(textbox).toHaveValue("");
  await textbox.fill("Unsent draft belonging to B");
  await group.locator(".yomni-assistant-list-item").click();
  await expect(textbox).toHaveValue("Unsent draft belonging to A");
  const groupB = page
    .locator(".yomni-assistant-contact")
    .filter({ hasText: "Assistant B" });
  await groupB.locator(".yomni-assistant-list-item").click();
  await expect(textbox).toHaveValue("Unsent draft belonging to B");
  await groupB
    .getByRole("button", { name: "收起对话: Assistant B", exact: true })
    .click();
  await page.reload();
  await expect(textbox).toHaveValue("Unsent draft belonging to B");
  await expect(
    groupB.getByRole("button", { name: "展开对话: Assistant B", exact: true }),
  ).toBeVisible();
  await group.locator(".yomni-assistant-list-item").click();
  await expect(textbox).toHaveValue("Unsent draft belonging to A");
  assert.equal((await list()).length, 2);
  record(
    "Two assistant drafts remain separate across switching and reload; collapse preference persists",
  );
  await groupAction("选择对话");
  await row(firstId).click();
  await row(secondId).click();
  await expect(group.locator(".conversation-batch-toolbar")).toContainText("2");
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(artifacts, "batch-selection.png") });
  await group
    .locator(".conversation-batch-toolbar")
    .getByRole("button", { name: "归档", exact: true })
    .click();
  await expect
    .poll(async () => (await list()).filter((chat) => chat.archived).length)
    .toBe(2);
  await groupAction("已归档对话");
  await action(secondId, "删除");
  const deletion = page
    .getByRole("dialog")
    .filter({ has: page.locator(".conversation-cleanup-choice") });
  await expect(deletion).toBeVisible();
  await deletion.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal((await list()).length, 2);
  await action(secondId, "删除");
  await deletion.getByRole("button", { name: "删除", exact: true }).click();
  await expect(deletion).not.toBeVisible();
  await expect.poll(async () => (await list()).length).toBe(1);
  await action(firstId, "取消归档");
  await groupAction("当前对话");
  await group
    .getByRole("button", { name: "伙伴操作: My assistant", exact: true })
    .click();
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(artifacts, "assistant-menu-light.png") });
  await page.getByRole("menuitem", { name: "记忆", exact: true }).click();
  await expect(page.locator(".yomni-assistant-profile")).toBeVisible();
  await page
    .locator(".yomni-assistant-profile")
    .getByRole("button", { name: "返回聊天", exact: true })
    .click();
  await expect(textbox).toHaveValue("Unsent draft belonging to A");
  await groupB
    .getByRole("button", { name: "伙伴操作: Assistant B", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "移除伙伴", exact: true }).click();
  const removeAssistant = page.getByRole("dialog", {
    name: "移除伙伴",
    exact: true,
  });
  await expect(removeAssistant).toContainText("工作区文件将保留");
  await removeAssistant
    .getByRole("button", { name: "取消", exact: true })
    .click();
  await expect(groupB).toBeVisible();
  await groupB
    .getByRole("button", { name: "伙伴操作: Assistant B", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "移除伙伴", exact: true }).click();
  await removeAssistant
    .getByRole("button", { name: "移除伙伴", exact: true })
    .click();
  await expect(groupB).toHaveCount(0);
  assert.equal((await list()).length, 1);
  record(
    "Batch archive, conversation delete/cancel, direct memory navigation, assistant removal/cancel passed",
  );
  await page
    .locator(".workspace-mode-switch")
    .filter({ visible: true })
    .first()
    .getByRole("tab", { name: "编程", exact: true })
    .click();
  const codingInput = page
    .locator(".workspace .composer textarea")
    .filter({ visible: true })
    .first();
  await expect(codingInput).toBeEditable();
  await fresh.click();
  assert.equal((await list()).length, 1);
  await expect(
    page.locator(`.app-sidebar [data-sidebar-session="${firstId}"]`),
  ).toHaveCount(0);
  await codingInput.fill("Coding sidebar regression");
  await codingInput.press("Enter");
  await expect(
    page.locator(".workspace .message-row.assistant").last(),
  ).toContainText("DRAFT_OK", { timeout: 45000 });
  await expect(page.locator(".workspace .plugin-header-slot")).toHaveCount(1);
  const codingChat = (await list()).find((chat) => !chat.hidden);
  assert.ok(codingChat);
  const codingRow = page
    .locator(`.app-sidebar [data-sidebar-session="${codingChat.id}"]`)
    .first();
  await codingRow.click({ button: "right" });
  await page.getByRole("menuitem", { name: "重命名", exact: true }).click();
  await page.locator(".conversation-inline-edit input").fill("Coding renamed");
  await page.locator(".conversation-inline-edit input").press("Enter");
  await expect(codingRow).toContainText("Coding renamed");
  await codingRow.click({ button: "right" });
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(artifacts, "coding-shared-menu.png") });
  await page.keyboard.press("Escape");
  const codingFold = page
    .locator(".conversation-list-tools .sidebar-group-toggle")
    .filter({ visible: true })
    .first();
  if (await codingFold.count()) {
    await codingFold.click();
    await expect(codingRow).not.toBeVisible();
    await codingFold.click();
    await expect(codingRow).toBeVisible();
  }
  await page
    .locator(".workspace-mode-switch")
    .filter({ visible: true })
    .first()
    .getByRole("tab", { name: "伙伴", exact: true })
    .click();
  await expect(textbox).toBeEditable();
  await expect(row(firstId)).toBeVisible();
  await expect(
    page.locator(
      `.yomni-assistant-conversations [data-sidebar-session="${codingChat.id}"]`,
    ),
  ).toHaveCount(0);
  record(
    "Programming mode uses the same row/menu and rename control; source visibility and mode round trip passed",
  );
  await fresh.click();
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(artifacts, "draft-dark.png") });
  await page.getByRole("button", { name: "模型与思考设置" }).click();
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(artifacts, "model-menu-dark.png") });
  await page.keyboard.press("Escape");
  await resizeNativeWorkbench(application, page, 800, 680);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(artifacts, "draft-narrow.png") });
  assert.equal(
    await page
      .locator(".assistant-plugin-native")
      .evaluate((n) => n.scrollWidth <= n.clientWidth),
    true,
  );
  await group
    .getByRole("button", { name: "伙伴操作: My assistant", exact: true })
    .click();
  await page.waitForTimeout(250);
  await page.screenshot({
    path: join(artifacts, "assistant-menu-dark-narrow.png"),
  });
  await page.keyboard.press("Escape");
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await page.reload();
  await expect(
    page.getByRole("button", {
      name: "Assistant actions: My assistant",
      exact: true,
    }),
  ).toBeVisible();
  await page
    .getByRole("button", {
      name: "Assistant actions: My assistant",
      exact: true,
    })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "Archived chats", exact: true }),
  ).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({
    path: join(artifacts, "assistant-menu-english.png"),
  });
  await page.keyboard.press("Escape");
  record(
    "History reopening, assistant-local new chat, second send, dark theme, model menu/Escape and narrow window passed",
  );
  await page
    .getByRole("button", {
      name: "Assistant actions: My assistant",
      exact: true,
    })
    .click();
  await page
    .getByRole("menuitem", { name: "Remove companion", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Remove companion", exact: true })
    .getByRole("button", { name: "Remove companion", exact: true })
    .click();
  const empty = page.locator(".assistant-plugin-empty");
  await expect(
    empty.getByRole("button", { name: "New companion", exact: true }),
  ).toBeVisible();
  await empty
    .getByRole("button", { name: "New companion", exact: true })
    .click();
  await expect(page.locator(".yomni-assistant-settings-dialog")).toBeVisible();
  await page
    .locator(".yomni-assistant-settings-dialog")
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  assert.equal((await list()).length, 2);
  record(
    "Removing the final assistant keeps conversation records and exposes a working create action",
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(
    logs.filter((value) =>
      /Service binding unavailable|Frontend service must be a declared data service/.test(
        value,
      ),
    ),
    [],
  );
  console.log(JSON.stringify({ artifacts, checks }));
} catch (error) {
  if (page)
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
  console.error(error);
  process.exitCode = 1;
} finally {
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify({ checks, errors, logs, requests }, null, 2),
  );
  server.closeAllConnections();
  server.close();
  if (application) {
    const child = application.process();
    await Promise.race([
      application.evaluate(({ app }) => app.exit(0)).catch(() => {}),
      new Promise((done) => setTimeout(done, 2000)),
    ]);
    if (child.exitCode === null) {
      await promisify(execFile)(
        "taskkill",
        ["/PID", String(child.pid), "/T", "/F"],
        { windowsHide: true },
      ).catch(() => {});
    }
  }
  process.exit(process.exitCode ?? 0);
}
