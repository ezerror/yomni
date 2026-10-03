import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, rm, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join, sep } from "node:path";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { enableDefaultAgent } from "./agent-runtime.mjs";

const root = await mkdtemp(join(tmpdir(), "modera-canvas-desktop-"));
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
  res.writeHead(200, { "Content-Type": "text/event-stream" }); res.end(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`);
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
let application;
let stage = "launch";
const watchdog = setTimeout(() => {
  console.error(`Canvas desktop timeout at ${stage}`);
  application?.process().kill();
  process.exit(1);
}, 90000);
watchdog.unref();
try {
  console.log("Canvas desktop: launching isolated host");
  application = await electron.launch({ args: ["--disable-gpu", resolve("core/tests/desktop/bootstrap.mjs")], env: { ...process.env,
    MODERA_TEST_DATA: data, MODERA_PLUGINS_DIR: resolve("../modera-plugins/plugins"), MODERA_DEFAULT_CONFIG: resolve("core/config/default.yml"),
    MODERA_TRUSTED_CORE_PLUGINS_DIR: resolve("../modera-plugins/plugins"), ELECTRON_RENDERER_URL: "" } });
  stage = "window"; console.log("Canvas desktop: host launched");
  const log = chunk => { void appendFile(join(artifacts, "host.log"), chunk).catch(() => {}); };
  application.process().stdout?.on("data", log);
  application.process().stderr?.on("data", log);
  const page = await application.firstWindow({ timeout: 20000 }); page.setDefaultTimeout(15000);
  stage = "workspace"; console.log("Canvas desktop: window ready");
  await expect(page.locator(".workspace")).toBeVisible(); await enableDefaultAgent(application, page);
  stage = "plugins"; console.log("Canvas desktop: native Agent enabled");
  const profile = await page.evaluate(async baseUrl => window.modera.models.saveProfile({ name: "Canvas fixture", protocol: "openai-chat", baseUrl, defaultModel: "test", models: ["test"], apiKey: "test-only" }), `http://127.0.0.1:${server.address().port}/v1`);
  // IPC fixture setup bypasses the settings form's profile refresh callback.
  await page.reload();
  await expect(page.locator(".workspace")).toBeVisible();
  await page.evaluate(async () => {
    for (const id of ["modera.interaction", "modera.subagents", "modera.canvas"]) {
      const projectId = id === "modera.subagents" ? "default" : null;
      const ticket = await window.modera.plugins.prepareEnable(id, projectId, true);
      if (!ticket.ok) throw Error(JSON.stringify(ticket));
      const enabled = await window.modera.plugins.setEnabled(id, projectId, true, ticket.value.token);
      if (!enabled.ok) throw Error(JSON.stringify(enabled));
    }
  });
  stage = "canvas"; console.log("Canvas desktop: Canvas enabled");
  await page.getByRole("navigation", { name: "工作台导航" }).getByRole("button", { name: "思维画布", exact: true }).click();
  await expect(page.locator(".plugin-workbench .plugin-frontend-surface")).toBeVisible();
  const inspect = code => application.evaluate(async ({ BrowserWindow }, script) => {
    const guests = BrowserWindow.getAllWindows().flatMap(window => window.contentView.children)
      .filter(view => view.getVisible() && view.webContents?.getURL().startsWith("df-plugin-ui:")).map(view => view.webContents);
    for (const guest of guests) {
      const state = await guest.executeJavaScript("window.moderaPlugin?.snapshot()").catch(() => null);
      if (state?.slot === "workbench" && state.view.title === "Thought canvas" && Array.isArray(state.view.data?.canvases)) return guest.executeJavaScript(script);
    }
    return null;
  }, code);
  await expect.poll(() => inspect("document.body.textContent")).toContain("思维画布");
  stage = "actions"; console.log("Canvas desktop: workbench ready");
  const action = (id, payload) => inspect(`window.moderaPlugin.action(${JSON.stringify(id)}, ${JSON.stringify(JSON.stringify(payload))})`);
  const canvas = async () => (await inspect("window.moderaPlugin.snapshot()"))?.view.data.documents[0];
  await action("create", { title: "Native canvas verification" });
  let document = await canvas();
  await action("settings", { canvasId: document.id, revision: document.revision, roleId: "explorer", selection: { profileId: profile.id, model: "test", reasoningEffort: "medium" } });
  for (const node of [
    { id: "source", kind: "material", title: "Evidence", body: "INCLUDED_CANVAS_EVIDENCE\n" + "x".repeat(8000), position: { x: 0, y: 0 } },
    { id: "removed", kind: "material", title: "Removed route", body: "EXCLUDED_CANVAS_ROUTE", position: { x: 0, y: 260 } },
    { id: "question", kind: "question", title: "Native question", body: "Compare the selected source", position: { x: 370, y: 0 } },
  ]) {
    document = await canvas(); await action("node", { canvasId: document.id, revision: document.revision, node: { ...node, answer: "", collapsed: false, excluded: false, roleId: "" } });
  }
  document = await canvas();
  await action("edge", { canvasId: document.id, revision: document.revision, edge: { id: "source-question", source: "source", target: "question", kind: "reference", depth: "node", order: 0, excluded: false } });
  document = await canvas();
  await action("edge", { canvasId: document.id, revision: document.revision, edge: { id: "removed-question", source: "removed", target: "question", kind: "structure", depth: "node", order: 1, excluded: false } });
  document = await canvas();
  await action("removeEdge", { canvasId: document.id, revision: document.revision, edgeId: "removed-question" });
  await action("focus", { canvasId: document.id, nodeId: "question" });
  let snapshot = await inspect("window.moderaPlugin.snapshot()"), preview = snapshot.view.data.previews.question;
  document = await canvas();
  await action("generate", { canvasId: document.id, revision: document.revision, nodeId: "question", hash: preview.hash });
  stage = "question"; console.log("Canvas desktop: native run started");
  await expect.poll(async () => (await canvas())?.runs[0]?.waitingForInput, { timeout: 20000 }).toBe(true);
  const run = (await canvas()).runs[0];
  assert.ok(JSON.stringify(requests[0].messages).includes("INCLUDED_CANVAS_EVIDENCE"));
  assert.equal(JSON.stringify(requests[0].messages).includes("EXCLUDED_CANVAS_ROUTE"), false);
  assert.ok(requests[0].tools.some(tool => tool.function.name === "ask_user_question"));
  await inspect(`window.moderaPlugin.openConversation(${JSON.stringify(run.target.sessionId)})`);
  await expect(page.locator(".workspace")).toBeVisible();
  const stored = await page.evaluate(id => window.modera.conversations.get(id), run.target.sessionId);
  assert.equal(stored.value.scheduledSource.owner, "modera.canvas"); assert.equal(stored.value.scheduledSource.conversationMode, "native");
  assert.equal(stored.value.messages[0].selectedContext.sources[0].id, "source");
  await expect(page.getByText("Keep the selected evidence?", { exact: true })).toBeVisible();
  await expect(page.getByText("Keep", { exact: true })).toBeVisible();
  await page.screenshot({ path: join(artifacts, "native-question.png") });
  // Use the existing interaction plugin's native question UI, never a Canvas-specific answer protocol.
  const labels = await page.locator("button").allTextContents();
  await writeFile(join(artifacts, "native-buttons.json"), JSON.stringify(labels, null, 2));
  await page.getByText("Keep", { exact: true }).click();
  await page.getByRole("button", { name: /提交|确认|Submit|Confirm/ }).last().click();
  await expect.poll(async () => (await page.evaluate(id => window.modera.conversations.get(id), run.target.sessionId)).value.run.status, { timeout: 20000 }).toBe("completed");
  stage = "return";
  await page.getByRole("navigation", { name: "工作台导航" }).getByRole("button", { name: "思维画布", exact: true }).click();
  await expect.poll(async () => (await canvas())?.nodes.find(node => node.id === "question")?.answer ?? "").toContain("natural-language answer");
  await page.screenshot({ path: join(artifacts, "canvas-result.png") });
  stage = "native-map";
  await inspect(`window.moderaPlugin.openConversation(${JSON.stringify(run.target.sessionId)})`);
  await page.getByRole("group", { name: "会话视图" }).getByRole("button", { name: "画布", exact: true }).click();
  await expect(page.locator(".workspace.native-conversation-view")).toBeVisible();
  await writeFile(join(artifacts, "native-ancestors.json"), JSON.stringify(await page.evaluate(() => { const rows = []; for (let element = document.querySelector('.native-conversation-graph .plugin-frontend-surface'); element; element = element.parentElement) rows.push({ name: element.className, bounds: element.getBoundingClientRect().toJSON(), overflow: getComputedStyle(element).overflow, viewport: [innerWidth, innerHeight] }); return rows; }), null, 2));
  await writeFile(join(artifacts, "native-layout.json"), JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.native-conversation-graph, .native-conversation-graph .plugin-frontend, .native-conversation-graph .plugin-frontend-surface')].map(element => ({ name: element.className, bounds: element.getBoundingClientRect().toJSON(), hidden: element.hidden, text: element.textContent, hit: document.elementFromPoint(element.getBoundingClientRect().x + 10, element.getBoundingClientRect().y + 10)?.className }))), null, 2));
  const inspectNative = code => application.evaluate(async ({ BrowserWindow }, script) => {
    const guests = BrowserWindow.getAllWindows().flatMap(window => window.contentView.children).filter(view => view.getVisible() && view.webContents?.getURL().startsWith("df-plugin-ui:"));
    for (const view of guests) {
      const state = await view.webContents.executeJavaScript("window.moderaPlugin?.snapshot()").catch(() => null);
      if (state?.view.data?.nativeConversation) return view.webContents.executeJavaScript(script);
    }
    return null;
  }, code);
  await expect.poll(() => inspectNative("document.querySelectorAll('.react-flow__node').length")).toBe(1);
  const initialNative = await inspectNative("window.moderaPlugin.snapshot()");
  assert.equal(initialNative.conversation.sessionId, run.target.sessionId);
  assert.equal(initialNative.conversation.messages[0].id, stored.value.messages[0].id);
  await inspectNative("document.querySelector('.react-flow__node').click()");
  await page.screenshot({ path: join(artifacts, "native-map-sidebar.png") });
  await page.locator(".composer-with-accessory textarea").fill("Continue this same native conversation.");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(() => inspectNative("document.querySelectorAll('.react-flow__node').length"), { timeout: 20000 }).toBe(2);
  const continued = await page.evaluate(id => window.modera.conversations.get(id), run.target.sessionId);
  assert.ok(continued.value.messages.some(message => message.role === "user" && message.content === "Continue this same native conversation."));
  await page.screenshot({ path: join(artifacts, "native-map-followup.png") });
  const nativeImage = await application.evaluate(async ({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) for (const view of window.contentView.children) {
      if (!view.getVisible() || !view.webContents?.getURL().startsWith("df-plugin-ui:")) continue;
      const state = await view.webContents.executeJavaScript("window.moderaPlugin?.snapshot()").catch(() => null);
      if (state?.view.data?.nativeConversation) return (await view.webContents.capturePage()).toPNG().toString("base64");
    }
    return null;
  });
  assert.ok(nativeImage);
  await writeFile(join(artifacts, "native-map-guest.png"), Buffer.from(nativeImage, "base64"));
  await expect.poll(async () => (await page.evaluate(id => window.modera.conversations.get(id), run.target.sessionId)).value.run.status).toBe("completed");
  stage = "selection-branch";
  await page.evaluate(() => {
    const element = document.querySelector('[data-message-role="assistant"] .message-content');
    const range = document.createRange(); range.selectNodeContents(element);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  });
  await page.getByRole("menuitem", { name: "解释选区", exact: true }).click();
  await expect(page.locator(".composer-with-accessory textarea")).toHaveValue(/请解释这段内容/);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(async () => {
    const id = (await inspectNative("window.moderaPlugin.snapshot()"))?.conversation?.sessionId;
    return !!id && id !== run.target.sessionId;
  }).toBe(true);
  const branchState = await inspectNative("window.moderaPlugin.snapshot()");
  const branchRecord = await page.evaluate(id => window.modera.conversations.get(id), branchState.conversation.sessionId);
  assert.equal(branchRecord.value.branchedFrom.sessionId, run.target.sessionId);
  assert.deepEqual(branchRecord.value.delegateExecution, stored.value.delegateExecution);
  assert.ok(branchRecord.value.messages.some(message => message.role === "user" && message.content.includes("请解释这段内容")));
  const originalAfterBranch = await page.evaluate(id => window.modera.conversations.get(id), run.target.sessionId);
  assert.equal(originalAfterBranch.value.messages.filter(message => message.role === "user").length, 2);
  await page.getByRole("group", { name: "会话视图" }).getByRole("button", { name: "对话", exact: true }).click();
  await expect(page.locator(".workspace.native-conversation-view")).toHaveCount(0);
  await expect(page.locator('[data-message-role="user"]').last()).toContainText("请解释这段内容");
  stage = "native-entrance";
  await page.getByRole("button", { name: "新对话", exact: true }).first().click();
  await page.getByRole("group", { name: "会话视图" }).getByRole("button", { name: "画布", exact: true }).click();
  await expect(page.locator(".workspace.native-conversation-empty")).toBeVisible();
  await page.locator(".composer-with-accessory textarea").fill("Start from the native canvas entrance.");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(() => inspectNative("document.querySelectorAll('.react-flow__node').length"), { timeout: 20000 }).toBe(1);
  const entrance = await inspectNative("window.moderaPlugin.snapshot()");
  const entranceRecord = await page.evaluate(id => window.modera.conversations.get(id), entrance.conversation.sessionId);
  assert.equal(entranceRecord.value.messages[0].content, "Start from the native canvas entrance.");
  assert.equal(entranceRecord.value.scheduledSource, undefined);
  await expect(page.getByRole("region", { name: "Keep the selected evidence?", exact: true })).toBeVisible();
  await page.getByText("Keep", { exact: true }).click();
  await page.getByRole("button", { name: /提交|确认|Submit|Confirm/ }).last().click();
  await expect.poll(async () => (await page.evaluate(id => window.modera.conversations.get(id), entrance.conversation.sessionId)).value.run.status).toBe("completed");
  await writeFile(join(artifacts, "result.json"), JSON.stringify({ simulatedProvider: true, actualHost: true, requests, sessionId: run.target.sessionId, runId: run.runId }, null, 2));
  console.log(`Canvas native desktop verification passed: ${artifacts}`);
} catch (error) {
  if (application) {
    const surfaces = await application.evaluate(async ({ BrowserWindow }) => {
      const values = [];
      for (const window of BrowserWindow.getAllWindows()) for (const view of window.contentView.children) {
        if (!view.webContents?.getURL().startsWith("df-plugin-ui:")) continue;
        values.push({ visible: view.getVisible(), snapshot: await view.webContents.executeJavaScript("window.moderaPlugin?.snapshot()").catch(cause => String(cause)), body: await view.webContents.executeJavaScript("document.body.innerText").catch(() => "") });
      }
      return values;
    }).catch(() => []);
    await writeFile(join(artifacts, "failure-surfaces.json"), JSON.stringify(surfaces, null, 2));
  }
  const page = application?.windows()[0];
  if (page) await page.screenshot({ path: join(artifacts, "failure.png"), timeout: 5000 }).catch(() => {});
  await writeFile(join(artifacts, "failure.json"), JSON.stringify({ stage, error: String(error), requests }, null, 2)); throw error;
} finally {
  clearTimeout(watchdog);
  if (application) {
    let timeout;
    try {
      await Promise.race([application.close(), new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Isolated Electron shutdown timed out")), 5000);
      })]);
    } catch {
      application.process().kill();
    } finally { clearTimeout(timeout); }
  }
  await new Promise(resolve => server.close(resolve));
  assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep)); await rm(root, { recursive: true, force: true });
}
