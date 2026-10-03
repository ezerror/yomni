import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { readFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, extname, sep, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "../../../../../modera-app/node_modules/@playwright/test/index.mjs";

const root = fileURLToPath(new URL("../../dist/ui/", import.meta.url));
const artifacts = fileURLToPath(new URL(`../../../../artifacts/canvas-ui/${new Date().toISOString().replace(/[:.]/g, "-")}/`, import.meta.url));
const storage = await mkdtemp(join(tmpdir(), "modera-canvas-ui-"));
await mkdir(artifacts, { recursive: true });
const controller = new AbortController();
const role = { id: "explorer", name: "Researcher", prompt: "Read only", enabled: true };
const selection = { profileId: "fixture", model: "model-a", reasoningEffort: "medium" };
const selectionOptions = { conversations: [], models: [{ profileId: "fixture", name: "Fixture", models: ["model-a"], efforts: { "model-a": ["low", "medium"] } }] };
const requests = [], runs = new Map();
const evidence = "VERIFIED_EVIDENCE: branches select the next request's context.\n" + "Long source content. ".repeat(100);
let count = 0, rejectActions = false;
let nativePresentation = false;
const nativeTranscript = { sessionId: "native-session", omittedMessages: 0, messages: [
  { id: "u1", role: "user", text: "Can context be polluted?" },
  { id: "a1", role: "assistant", text: "Yes. Select the relevant context for the next request." },
  { id: "u2", role: "user", text: "How can I verify the sources?" },
  { id: "a2", role: "assistant", text: "Inspect the original conversation and source material." },
] };
const api = {
  options: async () => selectionOptions,
  target: async (projectId, sessionId, selection) => ({ projectId, sessionId, selection }),
  prepare: async target => ({ ...target, sessionId: "native-session-" + ++count }),
  startRole: async (target, role, prompt, signal, options) => {
    requests.push({ target, role, prompt, options });
    const runId = "native-run-" + count;
    runs.set(runId, { outcome: "running", text: "Checking the selected evidence.", waitingForInput: true, tools: [{ id: "question", name: "ask_user_question", title: "Clarification" }] });
    return { runId };
  },
  inspect: async (_target, runId) => ({ busy: true, outcome: "running", runId }),
  snapshot: async (_target, runId) => runs.get(runId) ?? { outcome: "unknown", text: "", tools: [] },
  stop: async (_target, runId) => { runs.set(runId, { outcome: "cancelled", text: "", tools: [] }); },
};
const { activate } = createRequire(import.meta.url)("../../dist/index.cjs");
const contribution = await activate({ storagePath: storage, signal: controller.signal, scopeSignal: () => controller.signal,
  scheduling: api, history: { execute: async command => command.action === "conversations"
    ? { conversations: [{ id: "11111111-1111-4111-8111-111111111111", title: "Historical conversation", updatedAt: "now" }], nextCursor: null, historical: true }
    : { sessionId: command.sessionId, title: "Historical conversation", revision: "fixture-v1", nextCursor: null, historical: true, messages: [
      { id: "old-user", role: "user", text: "Historical question", offset: 0, nextOffset: null, createdAt: "now" },
      { id: "old-assistant", role: "assistant", text: "Historical answer", offset: 0, nextOffset: null, createdAt: "now" },
    ] } },
  services: { "modera.subagents.roles": { call: async () => ({ roles: [role] }) } }, invalidateUi() {},
});
const ui = contribution.ui.find(item => item.id === "modera.canvas.workbench"), context = { projectId: "project", sessionId: "", runId: "ui", signal: controller.signal };
const request = { id: "modera.canvas.workbench", projectId: "project", locale: "en" };
const nativeUi = contribution.ui.find(item => item.id === "modera.canvas.conversation");
const nativeContext = { ...context, sessionId: nativeTranscript.sessionId };
const nativeRequest = { ...request, id: nativeUi.id, sessionId: nativeTranscript.sessionId };
const snapshot = async () => nativePresentation
  ? { locale: "en", slot: "workbench", view: await nativeUi.render(nativeRequest, nativeContext), conversation: nativeTranscript }
  : { locale: "en", slot: "workbench", view: await ui.render(request, context) };
const act = async (id, payload = {}) => ui.act({ id, value: JSON.stringify(payload) }, context, request);
await act("create", { title: "Context research" });
let document = (await snapshot()).view.data.documents[0];
await act("settings", { canvasId: document.id, revision: document.revision, roleId: role.id, selection });
const node = (id, title, kind, body, position, answer = "") => ({ id, title, kind, body, answer, position, roleId: "", collapsed: false, excluded: false });
for (const item of [node("paper", "Paper evidence", "material", evidence, { x: 0, y: 0 }), node("guess", "Exploratory hypothesis", "question", "EXCLUDED_HYPOTHESIS", { x: 0, y: 260 }, "An unsupported guess."), node("summary", "Compare the evidence", "question", "Compare the selected findings.", { x: 380, y: 100 })]) {
  document = (await snapshot()).view.data.documents[0];
  await act("node", { canvasId: document.id, revision: document.revision, node: item });
}
for (const [source, kind, order] of [["paper", "reference", 0], ["guess", "structure", 1]]) {
  document = (await snapshot()).view.data.documents[0];
  await act("edge", { canvasId: document.id, revision: document.revision, edge: { id: source + "-summary", source, target: "summary", kind, depth: "node", order, excluded: false } });
}
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, "http://localhost").pathname;
    if (pathname === "/api/snapshot") { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(await snapshot())); return; }
    if (pathname === "/api/action") {
      if (rejectActions) throw Error("Fixture action failure");
      let body = ""; for await (const chunk of req) { body += chunk; if (body.length > 2000000) throw Error("Request too large"); }
      const input = JSON.parse(body);
      if (nativePresentation) await nativeUi.act({ id: input.id, value: JSON.stringify(input.payload) }, nativeContext, nativeRequest);
      else await act(input.id, input.payload);
      res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(await snapshot())); return;
    }
    const path = resolve(root, `.${decodeURIComponent(pathname === "/" ? "/index.html" : pathname)}`);
    assert.ok(path.startsWith(resolve(root) + sep));
    res.setHeader("Content-Type", ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css" })[extname(path)] ?? "application/octet-stream");
    res.end(await readFile(path));
  } catch (error) { res.writeHead(400, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: String(error) })); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({ channel: "chrome", headless: true });
const failures = [], checks = [];
let page;
async function load(width, height, theme = "light", locale = "en") {
  if (page) await page.close();
  page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
  page.on("pageerror", error => failures.push(error.stack ?? String(error)));
  page.setDefaultTimeout(7000);
  await page.addInitScript(({ theme, locale }) => {
    const listeners = new Set(), themeListeners = new Set(); window.__navigation = [];
    const withTheme = snapshot => ({ ...snapshot, locale, theme: { mode: theme, accent: "#3978f6", colors: {} } });
    const fetchJson = async (url, options) => { const response = await fetch(url, options), value = await response.json(); if (!response.ok) throw Error(value.error); return withTheme(value); };
    window.moderaPlugin = {
      ready: async () => {}, snapshot: () => fetchJson("/api/snapshot"),
      onChanged: listener => { listeners.add(listener); return () => listeners.delete(listener); },
      onThemeChanged: listener => { themeListeners.add(listener); return () => themeListeners.delete(listener); },
      action: async (id, value) => { const snapshot = await fetchJson("/api/action", { method: "POST", body: JSON.stringify({ id, payload: JSON.parse(value ?? "{}") }) }); listeners.forEach(listener => listener()); return snapshot; },
      openConversation: async sessionId => { window.__navigation.push(sessionId); },
      focusConversationMessage: async messageId => { window.__navigation.push(messageId); },
      openSettings: async () => { window.__navigation.push("settings"); },
    };
    setInterval(() => listeners.forEach(listener => listener()), 1000);
  }, { theme, locale });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await expect(page.locator(".react-flow__node")).toHaveCount(nativePresentation ? 2 : 3);
}
async function shot(name) { await page.screenshot({ path: resolve(artifacts, name + ".png"), fullPage: true }); }
async function layout() {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "Page has horizontal overflow");
  const bad = await page.locator(".cv-header,.cv-toolbar,.cv-inspector,.cv-status").evaluateAll(nodes => nodes.filter(node => { const r = node.getBoundingClientRect(); return r.left < -1 || r.right > innerWidth + 1; }).map(node => node.className));
  assert.deepEqual(bad, []); checks.push("viewport layout");
}
try {
  await load(1440, 1000);
  await shot("desktop-light"); await layout();
  await page.locator(".react-flow__node[data-id='paper']").click();
  await expect(page.locator(".cv-inspector")).toContainText("Paper evidence");
  await page.locator(".react-flow__node[data-id='paper'] header strong").dblclick();
  await expect(page.getByRole("textbox", { name: "Content", exact: true })).toHaveValue(evidence);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0); checks.push("editing loads full source rather than card excerpt");
  await page.getByRole("button", { name: "Canvas settings", exact: true }).click();
  await page.getByRole("combobox", { name: "Reasoning", exact: true }).click();
  await page.getByRole("option", { name: "low", exact: true }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  assert.equal((await snapshot()).view.data.documents[0].selection.reasoningEffort, "low");
  checks.push("canvas model settings persist through the UI");
  await page.locator(".react-flow__node[data-id='summary']").click();
  await expect(page.getByRole("button", { name: "Generate answer", exact: true })).toBeVisible();
  await expect(page.locator(".cv-context")).toContainText("Paper evidence");
  await page.locator(".react-flow__edge[data-id='guess-summary']").click({ force: true });
  await page.getByRole("button", { name: "Delete connection", exact: true }).click();
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
  await page.locator(".react-flow__node[data-id='summary']").click();
  await expect(page.locator(".cv-context")).not.toContainText("Exploratory hypothesis");
  await page.getByRole("button", { name: "Generate answer", exact: true }).click();
  await expect(page.getByRole("button", { name: "Answer in conversation", exact: true }).first()).toBeVisible();
  assert.equal(requests.length, 1); assert.ok(requests[0].options.context.sources.some(source => source.text.includes("VERIFIED_EVIDENCE")));
  assert.equal(JSON.stringify(requests[0]).includes("EXCLUDED_HYPOTHESIS"), false);
  checks.push("cut edge removes source from actual plugin run input");
  await page.getByRole("button", { name: "Answer in conversation", exact: true }).first().click();
  assert.deepEqual(await page.evaluate(() => window.__navigation), ["native-session-1"]); checks.push("native question navigation");
  await shot("desktop-wait");
  await page.locator(".react-flow__node[data-id='summary']").getByRole("button", { name: "Collapse", exact: true }).click();
  await expect(page.locator(".react-flow__node[data-id='summary'] .cv-node")).toHaveClass(/collapsed/);
  await page.locator(".react-flow__node[data-id='summary']").getByRole("button", { name: "Expand", exact: true }).click();
  checks.push("active-run display changes remain available");
  runs.set("native-run-1", { outcome: "completed", text: "The selected paper supports the conclusion. The hypothesis was not included.", tools: [] });
  await act("refresh");
  await expect(page.locator(".cv-inspector")).toContainText("The selected paper supports");
  checks.push("natural result writeback");
  const beforeDrag = (await snapshot()).view.data.previews.summary.hash;
  const oldPosition = (await snapshot()).view.data.documents[0].nodes.find(node => node.id === "paper").position;
  const header = await page.locator(".react-flow__node[data-id='paper'] header strong").boundingBox();
  await page.mouse.move(header.x + header.width / 2, header.y + header.height / 2);
  await page.mouse.down(); await page.mouse.move(header.x + header.width / 2 + 90, header.y + header.height / 2 + 30, { steps: 8 }); await page.mouse.up();
  await expect.poll(async () => (await snapshot()).view.data.documents[0].nodes.find(node => node.id === "paper").position.x).not.toBe(oldPosition.x);
  document = (await snapshot()).view.data.documents[0];
  await act("focus", { canvasId: document.id, nodeId: "summary" });
  assert.equal((await snapshot()).view.data.previews.summary.hash, beforeDrag);
  checks.push("drag persists position without changing context");
  const sourceHandle = await page.locator(".react-flow__node[data-id='paper'] .react-flow__handle.source").boundingBox();
  const targetHandle = await page.locator(".react-flow__node[data-id='guess'] .react-flow__handle.target").boundingBox();
  await page.mouse.move(sourceHandle.x + sourceHandle.width / 2, sourceHandle.y + sourceHandle.height / 2);
  await page.mouse.down(); await page.mouse.move(targetHandle.x + targetHandle.width / 2, targetHandle.y + targetHandle.height / 2, { steps: 12 }); await page.mouse.up();
  await expect(page.locator(".react-flow__edge")).toHaveCount(2);
  const connected = (await snapshot()).view.data.documents[0].edges.find(edge => edge.source === "paper" && edge.target === "guess");
  assert.equal(connected.kind, "structure");
  await page.locator(`.react-flow__edge[data-id='${connected.id}']`).click({ force: true });
  await page.getByRole("button", { name: "Delete connection", exact: true }).click();
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
  checks.push("handle gesture creates a persisted structural connection");
  await page.locator(".react-flow__pane").click({ position: { x: 20, y: 20 } });
  await page.locator(".react-flow__node[data-id='paper'] header strong").click({ modifiers: ["Control"] });
  await page.locator(".react-flow__node[data-id='summary'] header strong").click({ modifiers: ["Control"] });
  await expect(page.getByRole("button", { name: "Merge selected nodes", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Merge selected nodes", exact: true }).click();
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Combined evidence");
  await page.getByRole("textbox", { name: "Question", exact: true }).fill("Combine these sources");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(4);
  const merged = (await snapshot()).view.data.documents[0].nodes.find(node => node.title === "Combined evidence");
  assert.equal((await snapshot()).view.data.documents[0].edges.filter(edge => edge.target === merged.id).length, 2);
  await expect.poll(async () => (await snapshot()).view.data.previews[merged.id]?.context.sources.length).toBe(2);
  checks.push("multi-selection merge deduplicates selected evidence");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(3);
  await page.getByRole("button", { name: "Import history", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Historical conversation");
  await page.getByRole("button", { name: "Import conversation", exact: true }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(4);
  const imported = (await snapshot()).view.data.documents[0].nodes.find(node => node.title === "Historical question");
  await act("focus", { canvasId: document.id, nodeId: imported.id });
  assert.equal((await snapshot()).view.data.focusedNode.answer, "Historical answer");
  assert.deepEqual((await snapshot()).view.data.focusedNode.origin.messageIds, ["old-user", "old-assistant"]);
  checks.push("history picker imports sourced question and answer");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(3);
  await page.locator(".react-flow__node[data-id='summary']").click();
  await expect(page.getByRole("button", { name: "Branch question", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Branch question", exact: true }).click();
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Follow-up question");
  await page.getByRole("textbox", { name: "Question", exact: true }).fill("What evidence is still missing?");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(4); checks.push("branch creation");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(3);
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(4); checks.push("undo redo");
  // Restore fixture size for additional viewport loads.
  document = (await snapshot()).view.data.documents[0];
  const branch = document.nodes.find(node => node.title === "Follow-up question");
  await act("removeNode", { canvasId: document.id, revision: document.revision, nodeId: branch.id });
  const originalId = document.id;
  await page.getByRole("button", { name: "New canvas", exact: true }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Another canvas");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Canvas", exact: true })).toHaveAttribute("placeholder", "Another canvas");
  await page.getByRole("combobox", { name: "Canvas", exact: true }).click();
  await page.getByRole("option", { name: "Context research", exact: true }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(3);
  assert.equal((await snapshot()).view.data.documents[0].id, originalId);
  checks.push("new canvas selection and switching preserve independent graphs");
  const pendingDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export canvas", exact: true }).click();
  const download = await pendingDownload;
  const exported = await readFile(await download.path(), "utf8");
  assert.equal(JSON.parse(exported).graph.nodes.find(node => node.id === "paper").body, evidence);
  checks.push("export contains full source text");
  await load(1440, 1000, "dark", "zh-CN");
  await page.locator(".react-flow__node[data-id='summary']").click(); await layout(); await shot("desktop-dark-zh");
  await load(390, 844, "light", "zh-CN"); await layout(); await shot("mobile-canvas");
  await page.locator(".react-flow__node[data-id='summary']").click({ force: true }); await expect(page.locator(".cv-inspector")).toBeVisible(); await layout(); await shot("mobile-detail");
  await page.getByRole("button", { name: "关闭详情", exact: true }).click();
  rejectActions = true;
  await page.getByRole("button", { name: "新建问题", exact: true }).click();
  await page.getByRole("textbox", { name: "标题", exact: true }).fill("Failed edit");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Fixture action failure"); checks.push("action failure stays editable");
  await shot("mobile-error");
  rejectActions = false;
  nativePresentation = true;
  for (const [width, height, theme, locale] of [[1440, 1000, "light", "en"], [1440, 1000, "dark", "zh-CN"], [390, 844, "light", "zh-CN"]]) {
    await load(width, height, theme, locale);
    await page.waitForTimeout(400);
    await expect(page.locator(".cv-native-map")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("textbox")).toHaveCount(0);
    await page.locator(".react-flow__node[data-id='u2']").click();
    assert.deepEqual(await page.evaluate(() => window.__navigation), ["u2"]);
    const frames = await page.locator(".react-flow__node").evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
    assert.ok(frames.every(rect => rect.left >= 0 && rect.right <= width && rect.top >= 0 && rect.bottom <= height));
    await layout();
    await shot(`native-${width}-${theme}`);
    checks.push(`native transcript projection and focus ${width}/${theme}`);
  }
  assert.deepEqual(failures, []);
  await writeFile(resolve(artifacts, "result.json"), JSON.stringify({ checks, requests: requests.map(({ prompt, options }) => ({ prompt, context: options.context })), failures, simulatedModel: true }, null, 2));
  process.stdout.write(`Canvas UI checks passed: ${checks.length}. Evidence: ${artifacts}\n`);
} catch (error) {
  if (page) await shot("failure");
  await writeFile(resolve(artifacts, "failure.json"), JSON.stringify({ error: String(error), checks, failures }, null, 2));
  throw error;
} finally {
  controller.abort(); await browser.close(); await new Promise(resolve => server.close(resolve));
  await rm(storage, { recursive: true, force: true });
}
