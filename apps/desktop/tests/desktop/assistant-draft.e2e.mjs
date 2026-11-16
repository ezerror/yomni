import { _electron as electron, expect } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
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
    "pal.user-accounts: { enabled: true }",
    "pal.user-accounts: { enabled: false }",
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
  await page.evaluate(() => localStorage.setItem("pal.locale", "zh-CN"));
  await nativeServiceCall(page, "appearance", "setMode", { mode: "light" });
  await page.reload();
  const call = (alias, method, input = {}) =>
    nativeContributionCall(
      page,
      ["pal.app-shell.workspace"],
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
    .getByRole("tab", { name: "助理", exact: true })
    .click();
  const textbox = page.locator(".assistant-plugin-native .composer textarea");
  await expect(textbox).toBeEditable();
  const welcome = page.locator(
    ".assistant-plugin-native .mu-conversation-welcome",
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
    page.locator(".assistant-plugin-native .message-row.assistant").last(),
  ).toContainText("DRAFT_OK", { timeout: 45000 });
  const chats = await list();
  assert.equal(chats.length, 1);
  assert.equal(chats[0].hidden, true);
  assert.ok(chats[0].workspaceBinding?.path);
  record(
    "First send creates exactly one hidden assistant conversation with its workspace binding",
  );
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(artifacts, "conversation.png") });
  await fresh.click();
  await expect(welcome).toBeVisible();
  assert.equal((await list()).length, 1);
  await page.locator(".mu-assistant-conversation").first().click();
  await expect(
    page.locator(".assistant-plugin-native .message-row.user"),
  ).toContainText("First assistant draft message");
  const localNew = page
    .locator(".mu-assistant-list")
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
  record(
    "History reopening, assistant-local new chat, second send, dark theme, model menu/Escape and narrow window passed",
  );
  assert.deepEqual(errors, []);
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
    let timer;
    try {
      await Promise.race([
        (async () => {
          // Isolated fixture shutdown bypasses background provider teardown.
          await application.evaluate(({ app }) => app.exit(0)).catch(() => {});
          await application.close();
        })(),
        new Promise((resolve) => {
          timer = setTimeout(() => {
            application.process().kill();
            resolve();
          }, 8000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  process.exit(process.exitCode ?? 0);
}
