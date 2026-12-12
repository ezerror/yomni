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
// Only local, fixed text completions. This server never emits tool calls.
const server = createServer(async (request, response) => {
  if (request.method === "GET")
    return response
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ data: [{ id: "history-fixture" }] }));
  let raw = "";
  for await (const chunk of request) raw += chunk;
  const body = JSON.parse(raw);
  requests.push({ path: request.url, model: body.model });
  const text = JSON.stringify(body.messages ?? []);
  const content = text.includes("ASSISTANT_HISTORY_MARKER")
    ? "ASSISTANT_HISTORY_REPLY"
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
        input: { id: assistants[0].id, memoryEnabled: false },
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
  await composer.press("Enter");
  await expectHistory("CODING");
  await capture("coding-history");
  const codingRow = page.locator(".app-sidebar [data-sidebar-session]").first();
  const codingId = await codingRow.getAttribute("data-sidebar-session");
  const openCoding = () =>
    page
      .locator(`[data-sidebar-session="${codingId}"]:visible`)
      .first()
      .click();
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
  const fresh = () => page.locator(".app-sidebar .app-sidebar-new");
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
