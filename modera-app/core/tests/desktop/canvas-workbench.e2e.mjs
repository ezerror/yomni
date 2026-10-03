import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, rm, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join, sep } from "node:path";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { enableDefaultAgent } from "./agent-runtime.mjs";

const root = await mkdtemp(join(tmpdir(), "modera-project-canvas-"));
const data = join(root, "profile"), project = join(root, "project");
const artifacts = resolve("artifacts/desktop/canvas", new Date().toISOString().replace(/[:.]/g, "-"));
await Promise.all([mkdir(data), mkdir(project), mkdir(artifacts, { recursive: true })]);
await writeFile(join(data, "projects.json"), JSON.stringify({ activeId: "default", items: [{ id: "default", name: "Canvas fixture", path: project, source: "builtin" }] }));
const requests = [];
const server = createServer(async (req, res) => {
  let body = ""; for await (const chunk of req) body += chunk;
  const request = JSON.parse(body); requests.push(request);
  const hasAnswer = request.messages.some(message => message.role === "tool");
  const delta = hasAnswer ? { content: "The selected evidence is verified. This is a natural-language answer." } : {
    tool_calls: [{ index: 0, id: "canvas-question", type: "function", function: { name: "ask_user_question", arguments: JSON.stringify({ question: "Keep the selected evidence?", options: ["Keep", "Revise"] }) } }],
  };
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`);
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
let application, stage = "launch";
const watchdog = setTimeout(() => { application?.process().kill(); console.error(`Timeout at ${stage}`); process.exit(1); }, 90000);
watchdog.unref();
try {
  application = await electron.launch({ args: ["--disable-gpu", resolve("core/tests/desktop/bootstrap.mjs")], env: { ...process.env,
    MODERA_TEST_DATA: data, MODERA_PLUGINS_DIR: resolve("../modera-plugins/plugins"), MODERA_DEFAULT_CONFIG: resolve("core/config/default.yml"),
    MODERA_TRUSTED_CORE_PLUGINS_DIR: resolve("../modera-plugins/plugins"), ELECTRON_RENDERER_URL: "" } });
  const log = chunk => { void appendFile(join(artifacts, "host.log"), chunk).catch(() => {}); };
  application.process().stdout?.on("data", log); application.process().stderr?.on("data", log);
  const page = await application.firstWindow({ timeout: 20000 }); page.setDefaultTimeout(15000);
  await expect(page.locator(".workspace")).toBeVisible(); await enableDefaultAgent(application, page);
  await page.evaluate(baseUrl => window.modera.models.saveProfile({ name: "Canvas fixture", protocol: "openai-chat", baseUrl, defaultModel: "test", models: ["test"], apiKey: "test-only" }), `http://127.0.0.1:${server.address().port}/v1`);
  await page.reload(); await expect(page.locator(".workspace")).toBeVisible();
  await page.evaluate(async () => {
    for (const id of ["modera.interaction", "modera.canvas"]) {
      const ticket = await window.modera.plugins.prepareEnable(id, null, true);
      if (!ticket.ok) throw Error(JSON.stringify(ticket));
      const enabled = await window.modera.plugins.setEnabled(id, null, true, ticket.value.token);
      if (!enabled.ok) throw Error(JSON.stringify(enabled));
    }
  });
  await expect(page.getByRole("group", { name: "会话视图" })).toHaveCount(0);
  const nav = page.getByRole("navigation", { name: "工作台导航" });
  await expect(nav.getByRole("button", { name: "思维画布", exact: true })).toHaveCount(1);
  await nav.getByRole("button", { name: "思维画布", exact: true }).click();
  await expect(page.locator(".workspace.native-conversation-view")).toBeVisible();
  const inspect = script => application.evaluate(async ({ BrowserWindow }, code) => {
    for (const window of BrowserWindow.getAllWindows()) for (const view of window.contentView.children) {
      if (!view.getVisible() || !view.webContents?.getURL().startsWith("df-plugin-ui:")) continue;
      const state = await view.webContents.executeJavaScript("window.moderaPlugin?.snapshot()").catch(() => null);
      if (state?.view.data?.nativeConversation) return view.webContents.executeJavaScript(code);
    }
    return null;
  }, script);
  const snapshot = () => inspect("window.moderaPlugin.snapshot()");
  const record = id => page.evaluate(value => window.modera.conversations.get(value), id);
  const nodes = () => inspect("document.querySelectorAll('.react-flow__node').length");
  const composer = page.locator(".composer-with-accessory textarea");
  await expect(composer).toHaveCount(1);
  await expect(page.locator(".native-detail-shell")).toBeHidden();
  await expect(page.locator(".composer-with-accessory .empty-state")).toBeVisible();
  await page.screenshot({ path: join(artifacts, "workbench-empty.png") });
  stage = "root";
  await composer.fill("Can context be polluted?"); await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(nodes, { timeout: 20000 }).toBe(1);
  await expect(composer).toBeDisabled();
  await expect(page.getByRole("button", { name: /排队|追加|引导|Queue|Steer/ })).toHaveCount(0);
  await expect(page.locator(".native-detail-shell")).toBeVisible();
  await expect(page.locator(".native-detail-shell textarea[aria-label='消息']")).toHaveCount(1);
  await expect(page.locator(".workspace > .composer-with-accessory")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Keep the selected evidence?", exact: true })).toBeVisible();
  const rootState = await snapshot(), sourceId = rootState.conversation.sessionId;
  await page.getByText("Keep", { exact: true }).click();
  await page.getByRole("button", { name: /提交|确认|Submit|Confirm/ }).last().click();
  await expect.poll(async () => (await record(sourceId)).value.run.status).toBe("completed");
  await expect(composer).toBeEnabled();
  const initial = (await record(sourceId)).value;
  stage = "followup";
  await composer.fill("What evidence should I check?"); await composer.press("Enter");
  await expect.poll(nodes).toBe(2);
  await expect.poll(async () => (await record(sourceId)).value.run.status).toBe("completed");
  stage = "selection-branch";
  await inspect("document.querySelector('button[aria-label=\"查看完整会话\"]').click()");
  await expect(page.locator(".native-detail-shell")).toBeVisible();
  await expect(composer).toBeEnabled();
  await page.locator('[data-message-role="assistant"] .message-content').first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(350);
  await page.evaluate(() => {
    const element = document.querySelector('[data-message-role="assistant"] .message-content');
    const range = document.createRange(); range.selectNodeContents(element);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  });
  await page.getByRole("menuitem", { name: "解释选区", exact: true }).click();
  await expect.poll(nodes).toBe(3);
  const branchState = await snapshot(), branchId = branchState.conversation.sessionId;
  assert.notEqual(branchId, sourceId);
  const branch = (await record(branchId)).value;
  assert.match(branch.messages.filter(message => message.role === "user").at(-1).content, /请解释这段内容/);
  assert.equal(branch.branchedFrom.sessionId, sourceId);
  assert.ok(branch.branchedFrom.inheritedMessageCount > 0);
  assert.equal((await record(sourceId)).value.messages.filter(message => message.role === "user").length, 2);
  assert.equal(branchState.view.data.projectId, rootState.view.data.projectId);
  await expect.poll(() => inspect("document.querySelectorAll('.react-flow__edge').length")).toBe(2);
  await expect.poll(async () => (await record(branchId)).value.run.status).toBe("completed");
  stage = "read-parent-and-branch";
  const rootUser = initial.messages.find(message => message.role === "user");
  await inspect(`document.querySelector('[data-id="${sourceId}:${rootUser.id}"] button[aria-label="查看完整会话"]').click()`);
  await expect(page.locator(`[data-message-id="${rootUser.id}"]`)).toBeVisible();
  await composer.fill("Explore this earlier answer without the later question.");
  await expect.poll(nodes).toBe(3);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(nodes).toBe(4);
  const historicalState = await snapshot();
  const historical = (await record(historicalState.conversation.sessionId)).value;
  assert.equal(historical.branchedFrom.sessionId, sourceId);
  assert.equal(historical.messages.some(message => message.content === "What evidence should I check?"), false);
  await expect.poll(async () => (await record(historical.id)).value.run.status).toBe("completed");
  const actualInput = requests.at(-1).messages;
  assert.equal(JSON.stringify(actualInput).includes("What evidence should I check?"), false);
  stage = "reopen";
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await expect(page.locator(".native-detail-shell")).toBeHidden();
  await expect(composer).toBeHidden();
  await expect(page.locator(".workspace > .composer-with-accessory")).toHaveCount(0);
  await page.getByRole("button", { name: "主页", exact: true }).click();
  await expect(page.getByRole("group", { name: "会话视图" })).toHaveCount(0);
  const sessions = await page.evaluate(projectId => window.modera.conversations.list(projectId), rootState.view.data.projectId);
  assert.ok(JSON.stringify(sessions).includes(sourceId)); assert.ok(JSON.stringify(sessions).includes(branchId));
  await nav.getByRole("button", { name: "思维画布", exact: true }).click();
  await expect.poll(nodes).toBe(4);
  await expect(page.locator(".native-detail-shell")).toBeHidden();
  await page.screenshot({ path: join(artifacts, "workbench-native-process.png") });
  const nativeImage = await application.evaluate(async ({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) for (const view of window.contentView.children) {
      if (!view.getVisible() || !view.webContents?.getURL().startsWith("df-plugin-ui:")) continue;
      const state = await view.webContents.executeJavaScript("window.moderaPlugin?.snapshot()").catch(() => null);
      if (state?.view.data?.nativeConversation) return (await view.webContents.capturePage()).toPNG().toString("base64");
    }
  });
  assert.ok(nativeImage); await writeFile(join(artifacts, "project-map-guest.png"), Buffer.from(nativeImage, "base64"));
  stage = "narrow-details";
  const originalBounds = await application.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; const bounds = window.getBounds(); window.setMinimumSize(360, 600); window.setSize(560, 900); return bounds; });
  await expect(composer).toBeHidden();
  await page.getByRole("button", { name: "会话记录", exact: true }).click();
  await expect(page.locator(".native-detail-shell")).toBeVisible();
  await expect(composer).toBeVisible();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.equal(await page.evaluate(() => { const panel = document.querySelector(".native-detail-shell").getBoundingClientRect(); const footer = document.querySelector(".native-detail-footer").getBoundingClientRect(); return footer.top >= panel.top && footer.bottom <= panel.bottom + 1; }), true);
  await page.screenshot({ path: join(artifacts, "narrow-native-details.png") });
  await composer.fill("Preserve this follow-up draft.");
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await expect(composer).toBeHidden();
  await page.getByRole("button", { name: "会话记录", exact: true }).click();
  await expect(composer).toHaveValue("Preserve this follow-up draft.");
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await application.evaluate(({ BrowserWindow }, bounds) => BrowserWindow.getAllWindows()[0].setBounds(bounds), originalBounds);
  await expect.poll(nodes).toBe(4);
  await writeFile(join(artifacts, "result.json"), JSON.stringify({ simulatedProvider: true, actualHost: true, projectId: rootState.view.data.projectId, sourceId, branchId, historicalId: historical.id, requests }, null, 2));
  console.log(`Project canvas desktop passed: ${artifacts}`);
} catch (error) {
  const page = application?.windows()[0];
  if (page) await page.screenshot({ path: join(artifacts, "failure.png"), timeout: 5000 }).catch(() => {});
  await writeFile(join(artifacts, "failure.json"), JSON.stringify({ stage, error: String(error), requests }, null, 2)); throw error;
} finally {
  clearTimeout(watchdog);
  if (application) {
    let timeout;
    try { await Promise.race([application.close(), new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error("Shutdown timeout")), 5000); })]); }
    catch { application.process().kill(); }
    finally { clearTimeout(timeout); }
  }
  await new Promise(resolve => server.close(resolve));
  assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep)); await rm(root, { recursive: true, force: true });
}
