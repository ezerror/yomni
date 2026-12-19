import { _electron as electron, expect } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { localAuthFixture } from "./local-auth-fixture.mjs";
import {
  nativeContributionCall,
  nativeServiceCall,
  prepareAccount,
  openFirstBot,
  openProjectDraft,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const desktop = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const artifacts = join(
  desktop,
  "artifacts/desktop",
  `workspace-history-${Date.now()}`,
);
const profile = join(artifacts, "profile");
const workspace = join(profile, "workspace");
await mkdir(workspace, { recursive: true });
const fixture = await localAuthFixture();
const requests = [];
let cancellationPending = false;
// Only local, fixed text completions. This server never emits tool calls.
const server = createServer(async (request, response) => {
  if (request.method === "GET")
    return response
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ data: [{ id: "history-fixture" }] }));
  let raw = "";
  for await (const chunk of request) raw += chunk;
  const body = JSON.parse(raw);
  const text = JSON.stringify(body.messages ?? []);
  const role = text.includes("TURN_ROLE_MARKER");
  const privateHistory = text.includes("ASSISTANT_HISTORY_MARKER");
  const projectHistory = text.includes("CODING_HISTORY_MARKER");
  const last = JSON.stringify(
    body.messages?.filter((m) => m.role === "user").at(-1) ?? {},
  );
  requests.push({
    path: request.url,
    model: body.model,
    role,
    privateHistory,
    projectHistory,
  });
  if (role && last.includes("CANCEL_TURN")) {
    cancellationPending = true;
    const timeout = setTimeout(() => response.end(), 20000);
    response.on("close", () => clearTimeout(timeout));
    return;
  }
  const content = privateHistory
    ? "ASSISTANT_HISTORY_REPLY"
    : last.includes("ORDINARY_FOLLOWUP")
      ? role
        ? "ROLE_LEAK"
        : "ORDINARY_REPLY"
      : last.includes("TURN_TEST_QUESTION")
        ? role
          ? "GUEST_REPLY"
          : "MISSING_ROLE"
        : "CODING_HISTORY_REPLY";
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.end(
    `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 6 } })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const config = parse(
  await readFile(join(desktop, "config/default.yml"), "utf8"),
);
config.profiles.default.plugins["yomni.user-accounts"].config = fixture.config;
if (config.profiles.default.plugins["yomni.memory"])
  config.profiles.default.plugins["yomni.memory"].enabled = false;
const configFile = join(artifacts, "fixture.yml");
await writeFile(configFile, stringify(config));
const plugins =
  process.env.YOMNI_E2E_PLUGINS ?? (await prepareBundledPlugins());
const env = {
  ...process.env,
  YOMNI_DATA_DIR: profile,
  YOMNI_DEFAULT_CONFIG: configFile,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_DEV_BRIDGE_DIR",
  "YOMNI_CONFIG",
])
  delete env[key];
const result = {
  artifacts,
  plugins,
  checks: [],
  screenshots: [],
  errors: [],
  requests,
  fixtureToolCallsEmitted: 0,
};
let app, page;
const call = (alias, method, input) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
async function capture(name) {
  await page.waitForTimeout(400);
  const path = join(artifacts, name + ".png");
  await page.screenshot({ path, animations: "disabled" });
  result.screenshots.push(path);
}
async function expectHistory(name) {
  await expect(page.locator(".message-row.assistant").last()).toContainText(
    name + "_HISTORY_REPLY",
    { timeout: 45000 },
  );
}
try {
  app = await electron.launch({
    args: [desktop],
    cwd: desktop,
    env,
    timeout: 60000,
  });
  page = await workbenchPage(app);
  page.on("pageerror", (error) => result.errors.push(error.message));
  await prepareAccount(page, fixture.credentials);
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await call("projectOperations", "importDirectory", {
    path: workspace,
    displayName: "History fixture",
  });
  const model = await call("modelOperations", "save", {
    name: "Local history fixture",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: "local-fixture-only",
    defaultModel: "history-fixture",
    models: ["history-fixture"],
    enabled: true,
  });
  await call("modelOperations", "setDefault", {
    selection: {
      profileId: model.id,
      model: "history-fixture",
      reasoningEffort: "none",
    },
  });
  // Turn off the disposable assistant's memory through its ordinary declared command.
  await page.evaluate(async () => {
    const slot = "yomni.app-shell.workspace-modes";
    const root = (request) =>
      globalThis.yomniPlatform.ui.slotCall({ slot, locale: "zh-CN", request });
    const opened = await root({
      operation: "mount",
      slot,
      context: { locale: "zh-CN" },
    });
    try {
      const item = opened.snapshot.contributions.find(
        (item) => item.id === "yomni.app-assistants.workspace-mode",
      );
      const invoke = (input) =>
        root({
          operation: "invoke",
          mount: opened.id,
          handle: item.handle,
          command: "yomni.app-assistants.ui",
          input,
        });
      const assistants = await invoke({ operation: "list" });
      await invoke({
        operation: "update",
        input: {
          id: assistants[0].id,
          memoryEnabled: false,
          name: "Atlas",
          prompt: "TURN_ROLE_MARKER",
          tools: [],
        },
      });
    } finally {
      await root({ operation: "dispose", mount: opened.id });
    }
  });
  await page.reload();
  await resizeNativeWorkbench(app, page, 1180, 820);
  await expect(page.locator(".project-picker").first()).toBeVisible();
  let composer = page.locator(".composer textarea").first();
  await expect(composer).toBeEditable({ timeout: 45000 });
  await composer.fill("CODING_HISTORY_MARKER");
  // Simulate an upgrade with an unsent draft saved by the former role picker.
  await expect.poll(() =>
    page.evaluate(() => {
      const key = Object.keys(localStorage).find(
        (key) => key.includes("yomni.composer.draft.v1:") &&
          localStorage.getItem(key)?.includes("CODING_HISTORY_MARKER"),
      );
      if (!key) return false;
      const draft = JSON.parse(localStorage.getItem(key));
      draft.executor = { source: "yomni.agents.source", id: "engineering" };
      localStorage.setItem(key, JSON.stringify(draft));
      return true;
    }),
  ).toBe(true);
  await page.reload();
  await expect(composer).toHaveValue("CODING_HISTORY_MARKER");
  await expect(page.getByRole("button", {
    name: /选择智能体或团队|Choose an assistant or team/,
  })).toHaveCount(0);
  await composer.press("Enter");
  await expectHistory("CODING");
  await capture("coding-history");
  const codingRow = page.locator(".app-sidebar [data-sidebar-session]").first();
  const codingId = await codingRow.getAttribute("data-sidebar-session");
  const codingDraft = await call("workflowQuery", "get", { args: [codingId] });
  expect(codingDraft.executionBinding).toBeFalsy();
  result.checks.push("Legacy drafts keep their text and submit without a hidden role");
  const openCoding = async () => {
    const tree = page.locator(`.project-tree[data-project-id="${codingDraft.projectId}"]`);
    const toggle = tree.locator(".project-select").first();
    if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
    await tree.locator(`[data-sidebar-session="${codingId}"]:visible`).first().click();
  };
  await openFirstBot(page);
  composer = page.locator(".assistant-plugin-content .composer textarea");
  await expect(composer).toBeEditable({ timeout: 45000 });
  await composer.fill("ASSISTANT_HISTORY_MARKER");
  await composer.press("Enter");
  const assistantChat = page.locator(
    ".yomni-assistant-conversations [data-sidebar-session]",
  );
  const assistantId = await assistantChat.getAttribute("data-sidebar-session");
  await expect
    .poll(
      async () => {
        const saved = await call("workflowQuery", "get", {
          args: [assistantId],
        });
        return saved?.messages?.some(
          ({ content }) => content === "ASSISTANT_HISTORY_REPLY",
        );
      },
      { timeout: 45000 },
    )
    .toBe(true);
  await page.reload();
  await expectHistory("ASSISTANT");
  await capture("assistant-history");
  await openCoding();
  await expectHistory("CODING");
  await openFirstBot(page);
  await expectHistory("ASSISTANT");
  await page.evaluate(() => {
    const audit = {
      frames: 0,
      welcomeFrames: 0,
      wrongHistoryFrames: 0,
      loadingFrames: 0,
      samples: [],
      frame: 0,
    };
    const sample = () => {
      const selected = document.querySelector(".assistant-plugin-content")
        ? "Yomni Bots"
        : "Yomni Code";
      const content = document.querySelector(".yomni-chat-app-main");
      const text = content?.textContent ?? "";
      const welcome = !!content?.querySelector(
        ".new-conversation, .native-conversation-empty, .empty-state",
      );
      const loading = !!content?.querySelector(".conversation-restoring");
      const expected =
        selected === "Yomni Code"
          ? "CODING_HISTORY_REPLY"
          : "ASSISTANT_HISTORY_REPLY";
      const wrong = !loading && !text.includes(expected);
      audit.frames++;
      if (welcome) audit.welcomeFrames++;
      if (loading) audit.loadingFrames++;
      if (wrong) audit.wrongHistoryFrames++;
      if ((loading || welcome || wrong) && audit.samples.length < 12)
        audit.samples.push({
          selected,
          welcome,
          loading,
          text: text.slice(0, 160),
        });
      audit.frame = requestAnimationFrame(sample);
    };
    audit.frame = requestAnimationFrame(sample);
    globalThis.__historyTransitionAudit = audit;
  });
  for (let round = 0; round < 5; round++) {
    await openCoding();
    await expectHistory("CODING");
    if (round % 2) await assistantChat.click();
    else await openFirstBot(page);
    await expectHistory("ASSISTANT");
  }
  result.transition = await page.evaluate(() => {
    const audit = globalThis.__historyTransitionAudit;
    cancelAnimationFrame(audit.frame);
    const { frame, ...result } = audit;
    return result;
  });
  result.checks.push(
    "Both modes restore their selected message-bearing conversation directly across five round trips",
  );
  await page.reload();
  await expectHistory("ASSISTANT");
  await openCoding();
  await expectHistory("CODING");
  await capture("history-after-reload");
  result.checks.push("Saved history also restores after a page reload");
  const projectComposer = page.locator(".composer textarea:visible");
  const agents = page.locator(".composer-turn-agent:visible");
  const chip = page.locator(".composer-agent-chip:visible");
  await projectComposer.fill("@no-matching-guest");
  const menu = page.locator(".composer-mentions:visible");
  await expect(menu).toContainText("没有匹配项");
  await expect(menu.getByRole("button")).toHaveCount(0);
  const emptyWidth = await menu.evaluate((element) => element.clientWidth);
  await capture("mentions-empty");
  await page.locator(".message-row.assistant:visible").last().click();
  await expect(menu).toHaveCount(0);
  await expect(projectComposer).toHaveValue("@no-matching-guest");
  await projectComposer.fill("@Atlas");
  await expect(agents).toHaveCount(1);
  await projectComposer.press("Escape");
  await expect(agents).toHaveCount(0);
  await projectComposer.fill("@");
  await expect(agents.filter({ hasText: "Atlas" })).toBeVisible();
  expect(await menu.evaluate((element) => element.clientWidth)).toBe(emptyWidth);
  await projectComposer.press("ArrowDown");
  await expect(agents.nth(1)).toHaveAttribute("aria-selected", "true");
  await capture("turn-menu");
  const faces = await agents.evaluateAll((rows) =>
    rows.map((row) => getComputedStyle(row, "::before").backgroundColor),
  );
  expect(faces[1]).not.toEqual(faces[0]);
  await agents.filter({ hasText: "Atlas" }).click();
  await expect(chip).toContainText("Atlas");
  await chip.getByRole("button").click();
  await expect(chip).toHaveCount(0);
  await projectComposer.fill("TURN_TEST_QUESTION @Atl");
  await expect(agents).toHaveCount(1);
  await projectComposer.press("Enter");
  await expect(chip).toContainText("Atlas");
  await expect(projectComposer).toHaveValue("TURN_TEST_QUESTION ");
  await openFirstBot(page);
  await expectHistory("ASSISTANT");
  await expect(chip).toHaveCount(0);
  await projectComposer.fill("@Atlas");
  await expect(page.locator(".composer-mentions:visible")).toBeVisible();
  await page.waitForTimeout(350);
  await expect(agents).toHaveCount(0);
  await projectComposer.fill("");
  await openCoding();
  await expect(chip).toContainText("Atlas");
  await capture("turn-draft");
  await projectComposer.fill("TURN_TEST_QUESTION");
  await projectComposer.press("Enter");
  const lastReply = page.locator(".message-row.assistant:visible").last();
  await expect(lastReply).toContainText("GUEST_REPLY", { timeout: 30000 });
  await expect(chip).toHaveCount(0);
  const identity = page.locator(".conversation-agent-identity:visible");
  await expect(identity).toHaveCount(1);
  await expect(identity).toContainText("Atlas");
  await projectComposer.fill("ORDINARY_FOLLOWUP");
  await projectComposer.press("Enter");
  await expect(lastReply).toContainText("ORDINARY_REPLY", { timeout: 30000 });
  const saved = await call("workflowQuery", "get", { args: [codingId] });
  expect(saved.executionBinding).toBeFalsy();
  expect(
    saved.messages.filter((m) => m.turnAgent).map((m) => m.turnAgent.name),
  ).toEqual(["Atlas"]);
  expect(
    requests.some((r) => r.role && r.projectHistory && !r.privateHistory),
  ).toBe(true);
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await page.evaluate(() => {
    localStorage.setItem("yomni.locale", "en");
    const theme = JSON.parse(localStorage.getItem("yomni.theme") || "{}");
    localStorage.setItem(
      "yomni.theme",
      JSON.stringify({ ...theme, mode: "dark" }),
    );
  });
  await resizeNativeWorkbench(app, page, 900, 740);
  await page.reload();
  await expect(lastReply).toContainText("ORDINARY_REPLY", { timeout: 30000 });
  await expect(identity).toHaveCount(1);
  await expect(identity).toContainText("Atlas");
  await capture("turn-history-dark");
  await projectComposer.fill("@Atl");
  await expect(agents).toHaveCount(1);
  await capture("turn-menu-dark");
  await projectComposer.press("Enter");
  await expect(chip).toContainText("Atlas");
  async function recallQuestion(expectedIdentities, screenshot) {
    cancellationPending = false;
    await projectComposer.fill("CANCEL_TURN");
    await projectComposer.press("Enter");
    await expect.poll(() => cancellationPending, { timeout: 15000 }).toBe(true);
    await expect(identity).toHaveCount(expectedIdentities + 1);
    await projectComposer.press("Escape");
    await expect(projectComposer).toHaveValue("CANCEL_TURN", { timeout: 15000 });
    await expect(chip).toContainText("Atlas");
    await expect(identity).toHaveCount(expectedIdentities);
    await expect(page.locator(".message-row.user:visible", { hasText: "CANCEL_TURN" })).toHaveCount(0);
    if (expectedIdentities === 0) {
      await expect(page.locator(".app-sidebar")).not.toContainText("CANCEL_TURN");
      await expect(page.locator(".conversation-tabs:visible").first()).not.toContainText("CANCEL_TURN");
    }
    await expect(page.locator(".composer-run-panel:visible")).toHaveCount(0, { timeout: 8000 });
    await capture(screenshot);
  }
  await recallQuestion(1, "recall-existing");
  const recalled = await call("workflowQuery", "get", { args: [codingId] });
  expect(recalled.messages.map((m) => m.id)).toEqual(saved.messages.map((m) => m.id));
  await chip.getByRole("button").click();
  await projectComposer.fill("");
  result.checks.push("Early Escape restores the guest and question without altering prior history");
  result.checks.push(
    "One-turn role, project context, isolated drafts, removal and durable attribution",
  );
  const fresh = () => page.locator(".app-sidebar .app-sidebar-new");
  await fresh().click();
  await projectComposer.fill("@Atl");
  await expect(agents).toHaveCount(1);
  await projectComposer.press("Enter");
  await expect(chip).toContainText("Atlas");
  await projectComposer.press("Backspace");
  await expect(chip).toHaveCount(0);
  await projectComposer.fill("@Atl");
  await expect(agents).toHaveCount(1);
  await projectComposer.press("Enter");
  await expect(chip).toContainText("Atlas");
  await recallQuestion(0, "recall-first");
  result.checks.push("First-send recall survives the transition from draft to saved session");
  await projectComposer.fill("TURN_TEST_QUESTION");
  await projectComposer.press("Enter");
  await expect(lastReply).toContainText("GUEST_REPLY", { timeout: 30000 });
  await expect(identity).toHaveCount(1);
  await expect(chip).toHaveCount(0);
  await projectComposer.fill("ORDINARY_FOLLOWUP");
  await projectComposer.press("Enter");
  await expect(lastReply).toContainText("ORDINARY_REPLY", { timeout: 30000 });
  await expect(identity).toHaveCount(1);
  result.checks.push(
    "A first-turn mention leaves the new project chat unbound",
  );
  const activeId = await page.locator('[data-sidebar-session][aria-current="page"]:visible')
    .first().getAttribute("data-sidebar-session");
  expect(activeId).toBeTruthy();
  cancellationPending = false;
  await projectComposer.fill("@Atl");
  await expect(agents).toHaveCount(1);
  await projectComposer.press("Enter");
  await projectComposer.fill("CANCEL_TURN");
  await projectComposer.press("Enter");
  await expect.poll(() => cancellationPending, { timeout: 15000 }).toBe(true);
  await projectComposer.fill("NEXT_DRAFT");
  await projectComposer.press("Escape");
  await expect.poll(async () => {
    const snapshot = await call("workflowQuery", "get", { args: [activeId] });
    return snapshot?.run?.status;
  }, { timeout: 15000 }).toBe("cancelled");
  await expect(page.locator(".composer-run-panel:visible")).toHaveCount(0, { timeout: 8000 });
  await expect(projectComposer).toHaveValue("NEXT_DRAFT");
  await expect(chip).toHaveCount(0);
  await expect(page.locator(".message-row.user:visible", { hasText: "CANCEL_TURN" })).toHaveCount(1);
  result.checks.push("Escape preserves a newer draft and keeps the cancelled question in history");
  await fresh().click();
  await page.locator(".composer textarea").fill("UNSAVED_CODING_DRAFT");
  await openFirstBot(page);
  await expectHistory("ASSISTANT");
  await openProjectDraft(page);
  await expect(page.locator(".composer textarea")).toHaveValue(
    "UNSAVED_CODING_DRAFT",
  );
  await expect(page.locator(".message-row.assistant:visible")).toHaveCount(0);
  const botRow = page.locator(".yomni-assistant-contact-heading").first();
  await botRow.hover();
  await botRow.locator(".yomni-sidebar-group-action").click();
  await expect(page.locator(".assistant-plugin-content")).toBeVisible();
  await expect(page.locator(".composer textarea")).toBeEditable();
  await page.locator(".composer textarea").fill("UNSAVED_ASSISTANT_DRAFT");
  await openProjectDraft(page);
  await expect(page.locator(".composer textarea")).toHaveValue(
    "UNSAVED_CODING_DRAFT",
  );
  await openFirstBot(page);
  await expect(page.locator(".composer textarea")).toHaveValue(
    "UNSAVED_ASSISTANT_DRAFT",
  );
  await expect(page.locator(".message-row.assistant:visible")).toHaveCount(0);
  await capture("explicit-new-conversation-retained");
  result.checks.push(
    "Explicit new conversations and unsent drafts survive a mode round trip without reopening old history",
  );
  expect(result.transition.welcomeFrames).toBe(0);
  expect(result.transition.wrongHistoryFrames).toBe(0);
  expect(result.transition.loadingFrames).toBe(0);
  expect(result.errors).toEqual([]);
  result.passed = true;
} catch (error) {
  result.failure = String(error.stack ?? error);
  if (page) {
    await capture("failure").catch(() => {});
    await writeFile(
      join(artifacts, "failure-dom.html"),
      await page.content(),
    ).catch(() => {});
  }
  process.exitCode = 1;
} finally {
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  if (app) await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await fixture.close();
  server.close();
}
console.log(JSON.stringify(result, null, 2));
process.exit(process.exitCode ?? 0);
