import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { bundledPluginPath } from "./bundled-plugins.mjs";
import { enableDefaultAgent } from "./agent-runtime.mjs";
import { setupAdministrator, workspacePage } from "./account-pages.mjs";

const data = await mkdtemp(join(tmpdir(), "pal-assistants-desktop-"));
const artifacts = resolve("artifacts/desktop", `assistants-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
const enabled = new Set([
  "pal.default-agent",
  "pal.agents",
  "pal.interaction",
  "pal.filesystem",
  "pal.file-manager",
]);
const defaultConfig = (
  await readFile(resolve("config/default.yml"), "utf8")
).replace(
  /^(\s+)(pal\.[\w.-]+): \{ enabled: (?:true|false) \}$/gm,
  (_match, indent, id) => `${indent}${id}: { enabled: ${enabled.has(id)} }`,
);
const config = join(data, "fixture-default.yml");
await writeFile(config, defaultConfig);
const projectDirectory = join(data, "project-fixture");
await mkdir(projectDirectory, { recursive: true });

const errors = [];
const focusChecks = [];
const checks = [];
const modelChecksOnly = process.argv.includes("--models-only");
let modelChecksComplete = false;
const sidebarChecksOnly = process.argv.includes("--sidebar-only");
let sidebarChecksComplete = false;
const requests = [];
const rendererLogs = [];
let application;
let page;
let slowFinishedAt;
let rejectMemoryModel = false;
let tokenParameterCorrections = 0;
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const text = (message) =>
  typeof message?.content === "string"
    ? message.content
    : JSON.stringify(message?.content ?? "");
const server = createServer(async (request, response) => {
  if (request.url === "/v1/models") {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ data: [{ id: "assistant-fixture" }] }));
    return;
  }
  if (request.url !== "/v1/chat/completions") {
    response.writeHead(404);
    response.end();
    return;
  }
  let body = "";
  for await (const chunk of request) body += chunk;
  const input = JSON.parse(body);
  const userIndex = input.messages.findLastIndex(
    (message) => message.role === "user",
  );
  const query = text(input.messages[userIndex]);
  const memoryPrompt =
    !input.tools?.length &&
    (query.includes("INPUT (raw events to extract from):") ||
      query.includes("summary_markdown"));
  if (memoryPrompt && rejectMemoryModel) {
    response.writeHead(401, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        error: {
          code: "invalid_api_key",
          message: "Fixture authentication failed",
        },
      }),
    );
    return;
  }
  if (memoryPrompt && input.max_tokens) {
    tokenParameterCorrections++;
    response.writeHead(400, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        error: {
          code: "unsupported_parameter",
          param: "max_tokens",
          message:
            "Unsupported parameter max_tokens. Use max_completion_tokens instead.",
        },
      }),
    );
    return;
  }
  const results = input.messages
    .slice(userIndex + 1)
    .filter((message) => message.role === "tool");
  const system = input.messages
    .filter((message) => message.role === "system")
    .map(text)
    .join("\n");
  requests.push({
    at: Date.now(),
    model: input.model,
    query,
    system,
    tools: (input.tools ?? []).map((tool) => tool.function?.name),
    results: results.map(text),
  });
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  const send = (delta) =>
    response.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
  const call = (name, args) =>
    send({
      tool_calls: [
        {
          index: 0,
          id: `fixture-${name}-${requests.length}`,
          type: "function",
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    });
  if (query.includes("INPUT (raw events to extract from):")) {
    const raw = JSON.parse(
      query
        .split("INPUT (raw events to extract from):")
        .at(-1)
        .split("OUTPUT:")[0]
        .trim(),
    );
    if (query.includes("You are an Episode Extractor")) {
      const diary = raw.find(
        (event) =>
          event.event_type === "user_message" &&
          event.content.includes("felt anxious"),
      );
      send({
        content: JSON.stringify({
          episodes: diary
            ? [
                {
                  summary: "The user felt anxious after a difficult meeting.",
                  verbatim_quote: diary.content,
                  quote_event_id: diary.event_id,
                  source_refs: [diary.event_id],
                  occurred_at: diary.timestamp,
                  emotion: "anxious",
                  intensity: 4,
                  people: [],
                  topics: ["work"],
                },
              ]
            : [],
        }),
      });
    } else {
      const user = raw.find((event) => event.event_type === "user_message");
      send({
        content: JSON.stringify({
          candidates: user
            ? [
                {
                  candidate_type: "Fact",
                  title: "Acceptance source",
                  assertion: user.content,
                  verbatim_quote: user.content,
                  quote_event_id: user.event_id,
                  subject: {
                    name: "User",
                    entity_type: "Person",
                    entity_id_hint: "",
                  },
                  target_entities: [],
                  source_refs: [user.event_id],
                  confidence: "medium",
                  importance: "low",
                  recommended_action: "needs_review",
                  promotion_reason: "Review the source before accepting.",
                },
              ]
            : [],
        }),
      });
    }
  } else if (query.includes("summary_markdown")) {
    send({
      content: JSON.stringify({
        headline: "Assistant context",
        summary_markdown: "Reviewed assistant memories.",
        topics: ["preferences"],
      }),
    });
  } else if (
    !input.tools?.length &&
    (query.includes("episodes") ||
      query.includes("same_entity") ||
      query.includes("manual_documents"))
  ) {
    send({
      content: JSON.stringify({
        episodes: [],
        same_entity: false,
        decision: "keep",
        actions: [],
      }),
    });
  } else if (query.includes("fixture:workspace-task-write")) {
    if (!results.length)
      call("filesystem_create", {
        path: "task-workspace.txt",
        content: "Written by a detached assistant task\n",
      });
    else send({ content: "TASK_WORKSPACE_WRITTEN" });
  } else if (query.includes("fixture:workspace-write")) {
    if (!results.length)
      call("filesystem_create", {
        path: "workspace-check.txt",
        content: "Written in the assistant workspace\n",
      });
    else send({ content: "WORKSPACE_WRITTEN" });
  } else if (query.includes("fixture:workspace-read")) {
    if (!results.length)
      call("filesystem_read", { path: "workspace-check.txt" });
    else
      send({
        content: results
          .map(text)
          .join("\n")
          .includes("Edited in the workspace UI")
          ? "WORKSPACE_UI_EDIT_RECALLED"
          : "WORKSPACE_READ",
      });
  } else if (query.startsWith("[Subagent report:")) {
    send({ content: "DELEGATE_DONE" });
  } else if (query.includes("fixture:slow-task")) {
    await delay(9_000);
    if (response.destroyed) return;
    slowFinishedAt = Date.now();
    send({ content: "SLOW_TASK_RESULT" });
  } else if (query.includes("fixture:scheduled-task")) {
    send({ content: "SCHEDULED_TASK_RESULT" });
  } else if (query.includes("fixture:child-task")) {
    send({ content: "CHILD_RESULT" });
  } else if (query.includes("fixture:remember")) {
    if (!results.length)
      call("assistant_memory", {
        action: "save",
        text: "I prefer concise summaries",
        kind: "preference",
      });
    else send({ content: "MEMORY_SAVED" });
  } else if (query.includes("fixture:recall")) {
    if (!results.length)
      call("assistant_memory", { action: "search", query: "concise" });
    else
      send({
        content: results
          .map(text)
          .join("\n")
          .includes("I prefer concise summaries")
          ? "MEMORY_RECALLED"
          : "MEMORY_EMPTY",
      });
  } else if (query.includes("fixture:task-start")) {
    if (!results.length)
      call("assistant_task", {
        action: "start",
        title: "Slow fixture",
        prompt: "fixture:slow-task",
      });
    else send({ content: "TASK_CREATED" });
  } else if (query.includes("fixture:delegate")) {
    if (!results.length) call("assistant_agents", { action: "roles" });
    else {
      let roles;
      try {
        roles = JSON.parse(text(results.at(-1))).roles;
      } catch {}
      if (roles?.[0])
        call("assistant_agents", {
          action: "spawn",
          roleId: roles[0].id,
          task: "fixture:child-task",
          mode: "foreground",
        });
      else send({ content: "DELEGATE_DONE" });
    }
  } else if (query.includes("fixture:prompt")) {
    send({
      content: system.includes("PAL_E2E_DEFAULT_V2")
        ? "PROMPT_V2"
        : system.includes("PAL_E2E_DEFAULT_V1")
          ? "PROMPT_V1"
          : "PROMPT_MISSING",
    });
  } else if (query.includes("fixture:ping"))
    send({ content: "MAIN_AVAILABLE" });
  else send({ content: "PROJECT_REPLY" });
  response.end("data: [DONE]\n\n");
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
console.log("Assistant acceptance: local model ready");
const env = {
  ...process.env,
  PAL_TEST_DATA: data,
  PAL_PLUGINS_DIR: bundledPluginPath(""),
  PAL_TRUSTED_CORE_PLUGINS_DIR: bundledPluginPath(""),
  PAL_DEFAULT_CONFIG: config,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;

async function launch() {
  console.log("Assistant acceptance: launching isolated Electron");
  application = await electron.launch({
    args: [
      "--disable-gpu",
      "--no-sandbox",
      resolve("tests/desktop/bootstrap.mjs"),
    ],
    env,
  });
  const logs = [];
  application.process().stderr.on("data", (chunk) => {
    logs.push(String(chunk));
    void writeFile(join(artifacts, "electron-live.log"), logs.join(""));
  });
  application.process().stdout.on("data", (chunk) => logs.push(String(chunk)));
  application.process().once("exit", () => {
    void writeFile(
      join(artifacts, `electron-${Date.now()}.log`),
      logs.join(""),
    );
  });
  page = await application.firstWindow({ timeout: 30_000 });
  console.log("Assistant acceptance: first window loaded", page.url());
  page.on("console", (message) => {
    if (message.type() === "error")
      console.log("Initial renderer:", message.text());
  });
  await page.waitForFunction(
    () => Boolean(window.pal?.userAccounts),
    undefined,
    { timeout: 30000 },
  );
  const session = await page.evaluate(() => window.pal.userAccounts.session());
  console.log(
    "Assistant acceptance: account session ready",
    session.setupRequired,
  );
  if (session.setupRequired)
    page = await setupAdministrator(application, page, {
      username: "assistant-fixture",
      displayName: "Assistant fixture",
      password: "isolated-assistant-fixture-password",
    });
  else {
    if (!session.user)
      await page.evaluate(() =>
        window.pal.userAccounts.login(
          "assistant-fixture",
          "isolated-assistant-fixture-password",
        ),
      );
    page = await workspacePage(application);
  }
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type()))
      rendererLogs.push(message.text());
  });
  await page.waitForFunction(() => Boolean(window.pal?.assistants));
  return page;
}
async function step(name, operation) {
  if (modelChecksOnly && modelChecksComplete) return;
  if (sidebarChecksOnly && sidebarChecksComplete) return;
  console.log(`Assistant acceptance: ${name}`);
  await operation();
  checks.push(name);
}
async function shot(name) {
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(artifacts, `${name}.png`) });
}
async function mode(value) {
  const picker = page.locator(".mu-assistant-mode-switch");
  if ((await picker.innerText()).includes(value)) return;
  await picker.click();
  await page.getByRole("option", { name: value, exact: true }).click();
}
async function dismissOperationError() {
  const dismiss = page.getByRole("button", { name: "Dismiss", exact: true });
  if (await dismiss.isVisible()) await dismiss.click();
}
async function failNextAssistantList() {
  await application.evaluate(({ ipcMain }) => {
    const original = ipcMain._invokeHandlers.get("assistants:list");
    ipcMain.removeHandler("assistants:list");
    let fail = true;
    ipcMain.handle("assistants:list", (...args) => {
      if (fail) {
        fail = false;
        return {
          ok: false,
          error: {
            code: "CONNECTION_FAILED",
            source: "fixture.assistants",
            message: "Fixture list unavailable",
            retryable: true,
          },
        };
      }
      return original(...args);
    });
  });
}
async function send(message, expected) {
  const replies = page
    .locator(".message-row.assistant")
    .filter({ hasText: expected });
  const previousReplies = await replies.count();
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(input).toBeEditable();
  await input.fill(message);
  await expect(input).toHaveValue(message);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect
    .poll(() => replies.count(), { timeout: 25000 })
    .toBeGreaterThan(previousReplies);
  await expect(
    page.locator(".message-row.assistant").filter({ hasText: expected }).last(),
  ).toBeVisible({ timeout: 25_000 });
  await expect(
    page.getByRole("button", { name: "Send", exact: true }),
  ).toBeVisible({ timeout: 25_000 });
}
async function listAssistants() {
  return page.evaluate(async () => {
    const value = await window.pal.assistants.list();
    if (!value.ok) throw Error(value.error.message);
    return value.value;
  });
}
function assistantContact(name) {
  return page.locator(".mu-assistant-list-item").filter({ hasText: name });
}
async function conversations(id) {
  return page.evaluate(async (id) => {
    const value = await window.pal.assistants.conversations(id);
    if (!value.ok) throw Error(value.error.message);
    return value.value;
  }, id);
}
async function memories(id) {
  return page.evaluate(async (id) => {
    const value = await window.pal.assistants.memory.list(id);
    if (!value.ok) throw Error(value.error.message);
    return value.value;
  }, id);
}
async function tasks(id) {
  return page.evaluate(async (id) => {
    const value = await window.pal.assistants.tasks(id);
    if (!value.ok) throw Error(value.error.message);
    return value.value;
  }, id);
}
async function conversation(id) {
  return page.evaluate(async (id) => {
    const value = await window.pal.conversations.get(id);
    if (!value.ok) throw Error(value.error.message);
    return value.value;
  }, id);
}
async function newChat({ focus = true } = {}) {
  if (focus) await focusTestWindow();
  await expect(page.locator('section.workspace[aria-busy="true"]')).toHaveCount(
    0,
  );
  await page
    .getByRole("button", { name: /^New (?:conversation|chat)$/ })
    .first()
    .click();
  await expect(page.locator(".message-row.user")).toHaveCount(0, {
    timeout: 20000,
  });
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeEditable();
}
async function chooseModel(model) {
  const trigger = page.locator(".mu-model-selector-trigger");
  await expect(trigger).toBeEnabled();
  await trigger.click();
  const menu = page.locator(".mu-model-selector-popover");
  await menu.locator(".mu-model-selector-row").first().click();
  await menu
    .getByRole("button", { name: new RegExp(`^${model} · Assistant fixture`) })
    .click();
  await expect(menu).not.toBeVisible();
  await expect(trigger).toContainText(model);
}
async function openProfile(section = "Profile", chinese = false) {
  const region = page.getByRole("region", {
    name: chinese ? "个人档案" : "Assistant profile",
    exact: true,
  });
  if (!(await region.isVisible()))
    await page
      .locator(".topbar")
      .getByRole("button", {
        name: chinese ? "个人档案" : "Assistant profile",
        exact: true,
      })
      .click();
  await expect(region).toBeVisible();
  const navigation = region.getByRole("navigation", {
    name: chinese ? "个人档案分类" : "Assistant profile sections",
    exact: true,
  });
  const sectionButton = navigation.getByRole("button", {
    name: new RegExp(`^${section}(?:\\s+\\d+)?$`),
  });
  await sectionButton.click();
  await expect(sectionButton).toHaveAttribute("aria-current", "page");
  return region;
}
async function closeProfile(chinese = false) {
  await page
    .getByRole("button", {
      name: chinese ? "返回聊天" : "Back to chat",
      exact: true,
    })
    .click();
  await expect(
    page.getByRole("region", {
      name: chinese ? "个人档案" : "Assistant profile",
      exact: true,
    }),
  ).not.toBeVisible();
}
async function assertProfileHeaderAlignment(region, actionName, evidenceName) {
  const header = region.locator(".mu-assistant-profile-header-content");
  const content = region.locator(
    ".mu-assistant-profile-content > :first-child",
  );
  const action = header.getByRole("button", { name: actionName, exact: true });
  await expect(header).toBeVisible();
  await expect(content).toBeVisible();
  await expect(action).toBeVisible();
  assert.ok(
    (await page.evaluate(() => window.innerWidth)) >= 1100,
    "The profile alignment check exercises the wide-window content cap",
  );
  let rectangles;
  await expect
    .poll(async () => {
      const [headerBox, contentBox, actionBox] = await Promise.all([
        header.boundingBox(),
        content.boundingBox(),
        action.boundingBox(),
      ]);
      assert.ok(headerBox && contentBox && actionBox);
      rectangles = {
        header: headerBox,
        content: contentBox,
        action: actionBox,
      };
      const right = (box) => box.x + box.width;
      return Math.max(
        Math.abs(headerBox.x - contentBox.x),
        Math.abs(right(headerBox) - right(contentBox)),
        Math.abs(right(actionBox) - right(contentBox)),
      );
    })
    .toBeLessThanOrEqual(1);
  await writeFile(
    join(artifacts, `${evidenceName}.json`),
    JSON.stringify(rectangles, null, 2),
  );
}
async function openWorkspace() {
  await page
    .locator(".topbar")
    .getByRole("button", { name: "Workspace", exact: true })
    .click();
  await expect(page.locator(".file-manager-root:visible")).toBeVisible();
  await expect(
    page.locator(".file-manager-root:visible .tree-error"),
  ).toHaveCount(0);
  return page.locator(".file-manager-root:visible");
}
async function closeWorkspace() {
  await page
    .locator(".panel-region-right")
    .getByRole("button", { name: "Close tab", exact: true })
    .first()
    .click();
  await expect(page.locator(".file-manager-root:visible")).toHaveCount(0);
}
async function showHistory() {
  const trigger = page.getByRole("button", {
    name: "Chat history",
    exact: true,
  });
  if (!(await trigger.isVisible()))
    await page.getByRole("button", { name: "Overview", exact: true }).click();
  await trigger.click();
  await expect(
    page.getByRole("menu", { name: "Chat history", exact: true }),
  ).toBeVisible();
}
async function memoryOff() {
  const catalog = await page.evaluate(() =>
    window.pal.plugins.list("independent"),
  );
  const memory = catalog.plugins.find(
    (plugin) => plugin.manifest.id === "pal.memory",
  );
  assert.ok(
    memory,
    "The locked memory plugin is present for an explicit disabled-state check",
  );
  assert.equal(
    memory.enabled,
    false,
    JSON.stringify({ state: memory.state, enabled: memory.enabled }),
  );
  assert.notEqual(memory.state, "active");
}
async function viewport(width, height) {
  await application
    .browserWindow(page)
    .then((window) =>
      window.evaluate(
        (window, { width, height }) => window.setContentSize(width, height),
        { width, height },
      ),
    );
}
async function focusTestWindow() {
  // Electron accepts synthetic pointer events in a background window, while
  // public dialogs follow the native focus that a real user click supplies.
  const window = await application.browserWindow(page);
  const before = await window.evaluate((window) => ({
    id: window.id,
    focused: window.isFocused(),
    visible: window.isVisible(),
  }));
  await window.evaluate((window) => window.focus());
  await expect
    .poll(() => window.evaluate((window) => window.isFocused()))
    .toBe(true);
  focusChecks.push({
    before,
    after: await window.evaluate((window) => ({
      id: window.id,
      focused: window.isFocused(),
      visible: window.isVisible(),
    })),
  });
  await writeFile(
    join(artifacts, "native-window-focus.json"),
    JSON.stringify(focusChecks, null, 2),
  );
}
async function assertLayout() {
  const overflow = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
    errors: [...document.querySelectorAll(".operation-error-card")].map(
      (node) => node.textContent,
    ),
  }));
  assert.ok(
    overflow.document <= overflow.viewport + 1,
    JSON.stringify(overflow),
  );
  assert.deepEqual(overflow.errors, []);
}

let first;
let second;
let originalChat;
let scheduled;
let legacyProjectId;
try {
  await launch();
  await enableDefaultAgent(application, page);
  const profile = await page.evaluate(async (baseUrl) => {
    const profile = await window.pal.models.saveProfile({
      name: "Assistant fixture",
      protocol: "openai-chat",
      baseUrl,
      defaultModel: "assistant-fixture",
      models: ["assistant-fixture", "assistant-alternate", "memory-fixture"],
      apiKey: "isolated-fixture-only",
    });
    await window.pal.approvals.setMode("full");
    localStorage.setItem("pal.locale", "en");
    localStorage.setItem("pal.theme", JSON.stringify({ mode: "light" }));
    localStorage.setItem(
      "pal.modelSelection",
      JSON.stringify({
        profileId: profile.id,
        model: "assistant-fixture",
        reasoningEffort: "default",
      }),
    );
    return profile;
  }, `http://127.0.0.1:${server.address().port}/v1`);
  await application.evaluate(({ dialog }, directory) => {
    globalThis.__assistantOriginalProjectPicker = dialog.showOpenDialog;
    dialog.showOpenDialog = async (options) =>
      options.properties?.includes("openDirectory")
        ? { canceled: false, filePaths: [directory] }
        : globalThis.__assistantOriginalProjectPicker(options);
  }, projectDirectory);
  try {
    await page.evaluate(() => window.pal.projects.importDirectory());
  } finally {
    await application.evaluate(({ dialog }) => {
      dialog.showOpenDialog = globalThis.__assistantOriginalProjectPicker;
      delete globalThis.__assistantOriginalProjectPicker;
    });
  }
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.pal.projects.list())).activeId,
    )
    .not.toBe("independent");
  legacyProjectId = (await page.evaluate(() => window.pal.projects.list()))
    .activeId;
  await failNextAssistantList();
  await page.reload();
  const installLoadingProbe = () => {
    const probe = { observations: 0, editableWhileLoading: 0 };
    window.__assistantLoadingProbe = probe;
    const inspect = () => {
      const workspace = document.querySelector(
        'section.workspace[aria-busy="true"]',
      );
      const input = workspace?.querySelector('[aria-label="Message"]');
      if (!input) return;
      probe.observations += 1;
      if (
        !(
          input.disabled ||
          input.readOnly ||
          input.getAttribute("contenteditable") === "false"
        )
      )
        probe.editableWhileLoading += 1;
    };
    const observe = () => {
      new MutationObserver(inspect).observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["aria-busy", "disabled", "contenteditable"],
      });
      inspect();
    };
    if (document.body) observe();
    else document.addEventListener("DOMContentLoaded", observe, { once: true });
  };
  await page.addInitScript(installLoadingProbe);
  await page.evaluate(installLoadingProbe);
  await step(
    "assistant list failure has a working localized retry",
    async () => {
      await mode("Assistants");
      const failure = page.locator(".mu-assistant-list-error");
      await expect(failure).toContainText(
        "Couldn't load assistants. Try again.",
      );
      await dismissOperationError();
      await failure.getByRole("button", { name: "Retry", exact: true }).click();
      await expect(failure).toHaveCount(0);
      await expect(
        page.locator(".mu-assistant-list-item").first(),
      ).toBeVisible();
      await expect(
        page.getByRole("textbox", { name: "Message", exact: true }),
      ).toBeEditable();
      await shot("00-assistant-recovered-light");
      await mode("Projects");
    },
  );
  await step("legacy project mode remains usable", async () => {
    await expect(page.locator(".mu-assistant-mode-switch")).toContainText(
      "Projects",
    );
    await send("fixture:legacy-project", "PROJECT_REPLY");
    const projectSnapshot = await page.evaluate(() =>
      window.pal.projects.list(),
    );
    assert.equal(projectSnapshot.activeId, legacyProjectId);
    assert.ok(
      projectSnapshot.items.some((item) => item.id === legacyProjectId),
    );
    await shot("01-project-light");
    await assertLayout();
  });
  await step(
    "create assistant through the mode switch and settings dialog",
    async () => {
      await mode("Assistants");
      await page
        .getByRole("button", { name: "New assistant", exact: true })
        .click();
      const dialog = page.getByRole("dialog", {
        name: "New assistant",
        exact: true,
      });
      await dialog.getByLabel("Name", { exact: true }).fill("Fixture A");
      await dialog
        .getByLabel("Standing instructions", { exact: true })
        .fill("PAL_E2E_DEFAULT_V1");
      await dialog
        .getByRole("combobox", { name: "Default model", exact: true })
        .click();
      await page
        .getByRole("option", {
          name: "assistant-fixture Assistant fixture",
          exact: true,
        })
        .click();
      await shot("02-create-settings-light");
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      await expect(dialog).not.toBeVisible();
      await expect(page.locator(".topbar")).toContainText("Fixture A");
      await expect(page.locator(".topbar")).toBeVisible();
      await expect(
        page.locator('section.workspace[aria-busy="true"]'),
      ).toHaveCount(0);
      await expect(
        page.getByRole("textbox", { name: "Message", exact: true }),
      ).toBeEditable();
      await shot("02a-assistant-empty-light");
      await writeFile(
        join(artifacts, "02a-empty-layout.json"),
        JSON.stringify(
          await page.evaluate(() =>
            Object.fromEntries(
              [
                ".mu-conversation-welcome",
                ".conversation-scroller",
                ".messages",
                ".standard-conversation",
                ".workspace",
                ".composer-with-accessory",
              ].map((selector) => {
                const node = document.querySelector(selector);
                if (!node) return [selector, null];
                const box = node.getBoundingClientRect();
                const style = getComputedStyle(node);
                return [
                  selector,
                  {
                    x: box.x,
                    y: box.y,
                    width: box.width,
                    height: box.height,
                    display: style.display,
                    visibility: style.visibility,
                  },
                ];
              }),
            ),
          ),
          null,
          2,
        ),
      );
      first = (await listAssistants()).find(
        (item) => item.name === "Fixture A",
      );
      assert.ok(first);
      assert.equal(first.selection.model, "assistant-fixture");
      await memoryOff();
      await chooseModel("assistant-alternate");
      await send("fixture:prompt", "PROMPT_V1");
      assert.equal(
        requests.filter((entry) => entry.query === "fixture:prompt").at(-1)
          .model,
        "assistant-alternate",
      );
      originalChat = (await conversations(first.id))[0];
      assert.equal(originalChat.assistant.kind, "chat");
      await shot("03-assistant-chat-light");
    },
  );
  if (sidebarChecksOnly)
    await step(
      "assistant sidebar creates, lists and restores separate chats",
      async () => {
        const history = () =>
          page.getByRole("group", {
            name: "Chat history: Fixture A",
            exact: true,
          });
        const chat = (title) =>
          history().getByRole("button", { name: title, exact: true });
        await expect(
          history().locator('.mu-assistant-conversation[aria-current="page"]'),
        ).toHaveCount(1);
        await page
          .getByRole("button", { name: "New chat: Fixture A", exact: true })
          .click();
        await expect(page.locator(".message-row.user")).toHaveCount(0, {
          timeout: 20000,
        });
        await send("fixture:sidebar-second", "PROJECT_REPLY");
        const secondChat = (await listAssistants()).find(
          (item) => item.id === first.id,
        ).mainSessionId;
        assert.notEqual(secondChat, originalChat.id);
        assert.equal((await conversation(secondChat)).assistant.id, first.id);
        assert.equal(
          await realpath(
            (await conversation(secondChat)).workspaceBinding.path,
          ),
          await realpath(first.workspacePath),
        );
        await page.evaluate(
          async ({ first, second }) => {
            for (const [id, title] of [
              [first, "Earlier assistant chat"],
              [second, "Second assistant chat"],
            ]) {
              const result = await window.pal.conversations.update(id, {
                title,
              });
              if (!result.ok) throw Error(result.error.message);
            }
          },
          { first: originalChat.id, second: secondChat },
        );
        await expect(chat("Earlier assistant chat")).toBeVisible();
        await expect(chat("Second assistant chat")).toHaveAttribute(
          "aria-current",
          "page",
        );
        const input = page.getByRole("textbox", {
          name: "Message",
          exact: true,
        });
        await input.fill("Second chat unsent draft");
        await chat("Earlier assistant chat").click();
        await expect(page.locator(".message-row.user")).toContainText([
          "fixture:prompt",
        ]);
        await expect(chat("Earlier assistant chat")).toHaveAttribute(
          "aria-current",
          "page",
        );
        await expect(input).toHaveValue("");
        await chat("Second assistant chat").click();
        await expect(input).toHaveValue("Second chat unsent draft");
        const extra = await page.evaluate(async (id) => {
          const ids = [];
          for (let index = 1; index <= 8; index++) {
            const opened = await window.pal.assistants.open(id, {
              fresh: true,
            });
            if (!opened.ok) throw Error(opened.error.message);
            ids.push(opened.value.id);
            const renamed = await window.pal.conversations.update(
              opened.value.id,
              { title: `Saved chat ${index}` },
            );
            if (!renamed.ok) throw Error(renamed.error.message);
          }
          return ids;
        }, first.id);
        await expect(chat("Saved chat 8")).toBeVisible();
        const initialMore = history().getByRole("button", {
          name: "Show more",
          exact: true,
        });
        if (await initialMore.isVisible()) await initialMore.click();
        await expect(
          history().locator(".mu-assistant-conversation"),
        ).toHaveCount(10);
        await history()
          .getByRole("button", { name: "Show less", exact: true })
          .click();
        await expect(
          history().locator(".mu-assistant-conversation"),
        ).toHaveCount(8);
        await history()
          .getByRole("button", { name: "Show more", exact: true })
          .click();
        const hidden = await page.evaluate(
          (id) => window.pal.conversations.update(id, { hidden: true }),
          extra[0],
        );
        if (!hidden.ok) throw Error(hidden.error.message);
        await expect(chat("Saved chat 1")).toHaveCount(0);
        await expect(
          history().locator(".mu-assistant-conversation"),
        ).toHaveCount(9);
        await page.mouse.move(360, 100);
        await shot("sidebar-chats-light");
        await application.close();
        application = undefined;
        await launch();
        await expect(history()).toBeVisible();
        await expect(
          history().locator(".mu-assistant-conversation").first(),
        ).toBeVisible();
        const more = history().getByRole("button", {
          name: "Show more",
          exact: true,
        });
        if (await more.isVisible()) await more.click();
        await expect(chat("Earlier assistant chat")).toBeVisible();
        await chat("Second assistant chat").click();
        await expect(
          page.getByRole("textbox", { name: "Message", exact: true }),
        ).toHaveValue("Second chat unsent draft");
        const otherNewChat = page.getByRole("button", {
          name: "New chat: My assistant",
          exact: true,
        });
        await expect(otherNewChat).toBeEnabled();
        await otherNewChat.focus();
        await page.keyboard.press("Enter");
        await expect(page.locator(".topbar")).toContainText("My assistant");
        await expect(
          page.getByRole("group", {
            name: "Chat history: My assistant",
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          page.getByRole("group", {
            name: "Chat history: Fixture A",
            exact: true,
          }),
        ).toHaveCount(0);
        await expect(
          page.locator(".mu-assistant-conversations"),
        ).not.toContainText("Second assistant chat");
        await assistantContact("Fixture A").click();
        await expect(history()).toBeVisible();
        await expect(
          history().locator(".mu-assistant-conversation").first(),
        ).toBeVisible();
        if (await more.isVisible()) await more.click();
        await expect(chat("Earlier assistant chat")).toBeVisible();
        await page
          .getByRole("button", { name: "Account menu", exact: true })
          .click();
        await page
          .getByRole("menuitem", { name: "Appearance", exact: true })
          .hover();
        await page
          .getByRole("menuitem", { name: "Color mode", exact: true })
          .hover();
        await page.getByRole("menuitem", { name: "Dark", exact: true }).click();
        await expect(page.locator("html")).toHaveAttribute(
          "data-theme",
          "dark",
        );
        await viewport(760, 760);
        await expect(page.locator(".assistant-overview-slot")).toHaveCount(0);
        await assertLayout();
        await page.mouse.move(360, 100);
        await shot("sidebar-chats-narrow-dark");
        await page
          .getByRole("button", { name: "Account menu", exact: true })
          .click();
        await page
          .getByRole("menuitem", { name: "Appearance", exact: true })
          .hover();
        await page
          .getByRole("menuitem", { name: "Language", exact: true })
          .hover();
        await page
          .getByRole("menuitem", { name: "简体中文", exact: true })
          .click();
        await expect(
          page.getByRole("button", { name: "新聊天: Fixture A", exact: true }),
        ).toBeVisible();
        await expect(
          page.getByRole("group", { name: "聊天记录: Fixture A", exact: true }),
        ).toBeVisible();
        await shot("sidebar-chats-zh-dark");
        sidebarChecksComplete = true;
      },
    );
  await step("settings affect the next turn in an existing chat", async () => {
    const dialog = await openProfile();
    await shot("03b-profile-light");
    await dialog
      .getByLabel("Standing instructions", { exact: true })
      .fill("PAL_E2E_DEFAULT_V2");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      dialog.getByRole("button", { name: "Save", exact: true }),
    ).toBeEnabled();
    await expect
      .poll(
        async () =>
          (await listAssistants()).find((item) => item.id === first.id)?.prompt,
      )
      .toBe("PAL_E2E_DEFAULT_V2");
    await closeProfile();
    await send("fixture:prompt updated", "PROMPT_V2");
    const request = requests
      .filter((entry) => entry.query.includes("fixture:prompt updated"))
      .at(-1);
    assert.ok(request.system.includes("PAL_E2E_DEFAULT_V2"));
    assert.ok(!request.system.includes("PAL_E2E_DEFAULT_V1"));
  });
  await step(
    "assistant chat models switch after a reply and survive reload without changing defaults",
    async () => {
      await chooseModel("assistant-fixture");
      await send("fixture:prompt switched", "PROMPT_V2");
      assert.equal(
        requests
          .filter((entry) => entry.query === "fixture:prompt switched")
          .at(-1).model,
        "assistant-fixture",
      );
      await chooseModel("assistant-alternate");
      await page.reload();
      await expect(page.locator(".mu-model-selector-trigger")).toContainText(
        "assistant-alternate",
      );
      await send("fixture:prompt reloaded", "PROMPT_V2");
      assert.equal(
        requests
          .filter((entry) => entry.query === "fixture:prompt reloaded")
          .at(-1).model,
        "assistant-alternate",
      );
      assert.equal(
        (await listAssistants()).find((item) => item.id === first.id).selection
          .model,
        "assistant-fixture",
      );
      assert.equal(
        await page.evaluate(
          () => JSON.parse(localStorage.getItem("pal.modelSelection")).model,
        ),
        "assistant-fixture",
      );
      await shot("03c-chat-model-switch");
      await page.locator(".mu-model-selector-trigger").click();
      await expect(page.locator(".mu-model-selector-popover")).toBeVisible();
      await shot("03d-chat-model-menu");
      await page.keyboard.press("Escape");
    },
  );
  await step(
    "memory model settings are independent of the current chat model",
    async () => {
      const region = await openProfile("Memory");
      await region.getByRole("tab", { name: "Settings", exact: true }).click();
      await region
        .getByRole("combobox", { name: "Memory model", exact: true })
        .click();
      await page
        .getByRole("option", {
          name: "Assistant fixture / memory-fixture",
          exact: true,
        })
        .click();
      await region
        .getByRole("switch", { name: "Automatic extraction", exact: true })
        .uncheck();
      await region.getByRole("button", { name: "Save", exact: true }).click();
      await expect(region).toContainText("Saved");
      const settings = await page.evaluate(async (id) => {
        const result = await window.pal.assistants.memory.request(
          id,
          "settings_get",
        );
        if (!result.ok) throw Error(result.error.message);
        return result.value;
      }, first.id);
      assert.equal(settings.selection.model, "memory-fixture");
      await shot("03e-memory-model-settings");
      await region.getByRole("tab", { name: "Overview", exact: true }).click();
      await region
        .getByRole("button", { name: "Extract now", exact: true })
        .click();
      await expect
        .poll(
          () =>
            requests.some(
              (entry) =>
                entry.model === "memory-fixture" &&
                entry.query.includes("INPUT (raw events to extract from):"),
            ),
          { timeout: 20000 },
        )
        .toBe(true);
      await expect
        .poll(
          async () => {
            const result = await page.evaluate(
              (id) => window.pal.assistants.memory.request(id, "status"),
              first.id,
            );
            if (!result.ok) throw Error(result.error.message);
            return result.value;
          },
          { timeout: 20000 },
        )
        .toMatchObject({ failed: false, extracting: false });
      assert.ok(
        requests.some(
          (entry) =>
            entry.model === "memory-fixture" &&
            entry.query.includes("INPUT (raw events to extract from):"),
        ),
      );
      await closeProfile();
      await expect(page.locator(".mu-model-selector-trigger")).toContainText(
        "assistant-alternate",
      );
      if (modelChecksOnly) {
        await newChat({ focus: false });
        await expect(page.locator(".mu-model-selector-trigger")).toContainText(
          "assistant-fixture",
        );
        await send("fixture:ping new chat default", "MAIN_AVAILABLE");
        assert.equal(
          requests
            .filter((entry) => entry.query === "fixture:ping new chat default")
            .at(-1).model,
          "assistant-fixture",
        );
        await shot("03f-new-chat-default");
      }
      modelChecksComplete = true;
    },
  );
  await step(
    "assistant workspace is real, model-writable and editable through the public file panel",
    async () => {
      const current = (await listAssistants()).find(
        (item) => item.id === first.id,
      );
      assert.ok(current.workspacePath);
      first = current;
      assert.equal((await stat(first.workspacePath)).isDirectory(), true);
      assert.equal(originalChat.projectId, "independent");
      const bound = await conversation(originalChat.id);
      assert.equal(
        await realpath(bound.workspaceBinding.path),
        await realpath(first.workspacePath),
      );
      await send(
        "fixture:workspace-write a relative path",
        "WORKSPACE_WRITTEN",
      );
      assert.equal(
        await readFile(
          join(first.workspacePath, "workspace-check.txt"),
          "utf8",
        ),
        "Written in the assistant workspace\n",
      );
      await expect(
        page.getByRole("button", {
          name: "Conversation location",
          exact: true,
        }),
      ).toHaveCount(0);
      await viewport(1400, 900);
      const panel = await openWorkspace();
      const entry = panel.getByRole("treeitem", {
        name: "workspace-check.txt",
        exact: true,
      });
      await entry.click();
      const editor = panel
        .locator(".file-pane:not([inert]) .editor-host")
        .getByRole("textbox");
      await expect(editor).toContainText("Written in the assistant workspace");
      await editor.click();
      await page.keyboard.press("ControlOrMeta+End");
      await page.keyboard.type("Edited in the workspace UI\n");
      await page.keyboard.press("ControlOrMeta+s");
      await expect
        .poll(() =>
          readFile(join(first.workspacePath, "workspace-check.txt"), "utf8"),
        )
        .toContain("Edited in the workspace UI");
      await expect(panel.getByLabel("Modified", { exact: true })).toHaveCount(
        0,
      );
      await focusTestWindow();
      await entry.click({ button: "right" });
      await page
        .getByRole("menuitem", { name: "New file", exact: true })
        .click();
      const create = page.getByRole("dialog", {
        name: "New file",
        exact: true,
      });
      await create
        .getByLabel("Name", { exact: true })
        .fill("created-from-ui.txt");
      await create.getByRole("button", { name: "OK", exact: true }).click();
      await expect(
        panel.getByRole("treeitem", {
          name: "created-from-ui.txt",
          exact: true,
        }),
      ).toBeVisible();
      assert.equal(
        (await stat(join(first.workspacePath, "created-from-ui.txt"))).isFile(),
        true,
      );
      await shot("03a-workspace-light");
      await assertLayout();
      await closeWorkspace();
      await send(
        "fixture:workspace-read the UI edit",
        "WORKSPACE_UI_EDIT_RECALLED",
      );
    },
  );
  await step(
    "memory tools persist without Hindsight and survive a new chat",
    async () => {
      await send(
        "fixture:remember I prefer concise summaries. Please remember this preference.",
        "MEMORY_SAVED",
      );
      const record = (await memories(first.id)).find(
        (entry) => entry.text === "I prefer concise summaries",
      );
      assert.equal(record?.kind, "preference");
      assert.equal(record?.source.kind, "user");
      await newChat();
      await expect(page.locator(".mu-model-selector-trigger")).toContainText(
        "assistant-fixture",
      );
      const current = (await listAssistants()).find(
        (item) => item.id === first.id,
      );
      const fresh = await conversation(current.mainSessionId);
      assert.notEqual(fresh.id, originalChat.id);
      assert.equal(
        await realpath(fresh.workspaceBinding.path),
        await realpath(first.workspacePath),
      );
      await send(
        "fixture:workspace-read after a new chat",
        "WORKSPACE_UI_EDIT_RECALLED",
      );
      await send("fixture:recall concise preference", "MEMORY_RECALLED");
      assert.ok((await conversations(first.id)).length >= 2);
      await showHistory();
      await expect(
        page.getByRole("menu", { name: "Chat history", exact: true }),
      ).toBeVisible();
      await shot("04-history-light");
      await page.keyboard.press("Escape");
      await expect(
        page.getByRole("menu", { name: "Chat history", exact: true }),
      ).not.toBeVisible();
    },
  );
  await step(
    "profile memory supports add, edit, delete and returning to chat",
    async () => {
      const dialog = await openProfile("Memory");
      await dialog
        .getByRole("tab", { name: "Memory library", exact: true })
        .click();
      await dialog.getByRole("tab", { name: "List", exact: true }).click();
      await expect(
        dialog
          .locator(".mu-assistant-profile-header")
          .getByRole("button", { name: "Add memory", exact: true }),
      ).toBeVisible();
      await assertProfileHeaderAlignment(
        dialog,
        "Add memory",
        "05-memory-alignment",
      );
      await dialog
        .getByRole("button", { name: "Add memory", exact: true })
        .click();
      await page
        .getByRole("dialog", { name: "Add memory", exact: true })
        .getByLabel("Memory", { exact: true })
        .fill("Manual fixture fact");
      await page
        .getByRole("dialog", { name: "Add memory", exact: true })
        .getByRole("button", { name: "Save", exact: true })
        .click();
      const entry = dialog
        .locator(".mu-memory-record")
        .filter({ hasText: "Manual fixture fact" });
      await expect(entry).toBeVisible();
      await entry.getByRole("button", { name: "Edit", exact: true }).click();
      await page
        .getByRole("dialog", { name: "Edit", exact: true })
        .getByLabel("Memory", { exact: true })
        .fill("Updated fixture fact");
      await page
        .getByRole("dialog", { name: "Edit", exact: true })
        .getByRole("button", { name: "Save", exact: true })
        .click();
      const updated = dialog
        .locator(".mu-memory-record")
        .filter({ hasText: "Updated fixture fact" });
      await expect(updated).toBeVisible();
      await shot("05-memory-light");
      await updated
        .getByRole("button", { name: "Forget", exact: true })
        .click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Confirm", exact: true })
        .click();
      await expect(updated).toHaveCount(0);
      await closeProfile();
      assert.ok(
        !(await memories(first.id)).some((entry) =>
          entry.text.includes("fixture fact"),
        ),
      );
    },
  );
  await step(
    "expert memory workbench exposes real documents, extraction, diary, settings and storage",
    async () => {
      await send(
        "I felt anxious after a difficult meeting today. fixture:ping",
        "MAIN_AVAILABLE",
      );
      const region = await openProfile("Memory");
      const tab = async (name) => {
        await region.getByRole("tab", { name, exact: true }).click();
        await expect(region.locator(".mu-memory-workspace")).toBeVisible();
      };
      await region
        .getByRole("button", { name: "Extract now", exact: true })
        .click();
      await expect(
        region.getByRole("button", {
          name: "Extracting memories",
          exact: true,
        }),
      ).not.toBeVisible({ timeout: 60000 });
      await expect(region.locator(".mu-dialog-notice-error")).toHaveCount(0);
      await shot("05a-memory-overview-light");
      await tab("User profile");
      await shot("05b-memory-user-profile");
      await tab("Candidates");
      await expect(region.locator(".mu-memory-record").first()).toBeVisible();
      await region
        .getByRole("button", { name: "View sources", exact: true })
        .first()
        .click();
      await expect(
        page.getByRole("dialog", { name: "Details", exact: true }),
      ).toBeVisible();
      await shot("05c-memory-source-dialog");
      await page.keyboard.press("Escape");
      const accept = region
        .getByRole("button", { name: "Accept", exact: true })
        .first();
      if (await accept.isVisible()) {
        await accept.click();
        await page
          .getByRole("dialog")
          .getByRole("button", { name: "Confirm", exact: true })
          .click();
      }
      await tab("Memory library");
      await region
        .getByRole("tab", { name: "Raw material", exact: true })
        .click();
      await expect(region.locator(".mu-memory-record").first()).toBeVisible();
      await shot("05d-memory-raw-material");
      for (const [name, filename, value] of [
        [
          "Strong memory",
          "MEMORY.md",
          "Owner rule: discuss plans before publishing.",
        ],
        ["User file", "USER.md", "Call me Alex. Prefer concise answers."],
      ]) {
        await tab(name);
        const field = region.getByLabel(filename, { exact: true });
        await expect(field).toBeEditable();
        await field.fill(value);
        await region.getByRole("button", { name: "Save", exact: true }).click();
        await expect(region).toContainText("Document saved");
        assert.equal(
          await readFile(join(first.workspacePath, filename), "utf8"),
          value,
        );
      }
      await shot("05e-memory-user-file");
      await tab("Emotional diary");
      await expect(region).toContainText(
        "The user felt anxious after a difficult meeting.",
      );
      await shot("05f-memory-emotional-diary");
      await tab("Organization log");
      await expect(region.locator(".mu-memory-record").first()).toBeVisible();
      await tab("Conversations");
      await region.locator(".mu-memory-topic > summary").first().click();
      await expect(
        region.getByRole("button", { name: "Open chat", exact: true }).first(),
      ).toBeVisible();
      await shot("05g-memory-conversations");
      await tab("Proactive care");
      await region
        .getByLabel("Active hours start", { exact: true })
        .fill("10:00");
      await region.getByRole("button", { name: "Save", exact: true }).click();
      await expect(region).toContainText("Saved");
      await tab("Settings");
      await region
        .getByRole("combobox", { name: "Memory model", exact: true })
        .click();
      await page
        .getByRole("option", {
          name: "Assistant fixture / memory-fixture",
          exact: true,
        })
        .click();
      await region
        .getByRole("switch", { name: "Automatic extraction", exact: true })
        .uncheck();
      await region
        .getByLabel("Output token limit (0 = automatic)", { exact: true })
        .fill("0");
      await region
        .getByLabel("OpenAI-compatible request parameters (JSON)", {
          exact: true,
        })
        .fill('{"temperature":0.1}');
      await region.getByRole("button", { name: "Save", exact: true }).click();
      await expect(region).toContainText("Saved");
      const memorySettings = await page.evaluate(async (id) => {
        const result = await window.pal.assistants.memory.request(
          id,
          "settings_get",
        );
        if (!result.ok) throw Error(result.error.message);
        return result.value;
      }, first.id);
      assert.equal(memorySettings.selection.model, "memory-fixture");
      assert.equal(
        (await listAssistants()).find((item) => item.id === first.id).selection
          .model,
        "assistant-fixture",
      );
      await region
        .getByRole("button", { name: "Check storage", exact: true })
        .click();
      await expect(region).toContainText("Healthy");
      await region
        .getByRole("button", { name: "Create backup", exact: true })
        .click();
      await expect(region).toContainText("Backup created");
      const exported = join(artifacts, "memory.hmpkg");
      await (
        await application.browserWindow(page)
      ).evaluate((window, path) => {
        window.webContents.session.once("will-download", (_event, item) =>
          item.setSavePath(path),
        );
      }, exported);
      await region
        .getByRole("button", { name: "Export memory", exact: true })
        .click();
      await expect
        .poll(async () => (await stat(exported).catch(() => null))?.size ?? 0, {
          timeout: 20000,
        })
        .toBeGreaterThan(0);
      assert.equal((await readFile(exported)).subarray(0, 2).toString(), "PK");
      await region
        .getByLabel("Memory package", { exact: true })
        .setInputFiles(exported);
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Import memory", exact: true })
        .click();
      await expect(region).toContainText("Memories imported");
      await shot("05h-memory-settings-storage");
      await closeProfile();
    },
  );
  await step(
    "memory failures show an actionable reason and retry without duplicating evidence",
    async () => {
      assert.ok(
        tokenParameterCorrections > 0,
        "The memory pipeline negotiated the supported token parameter",
      );
      await send(
        "fixture:ping I prefer short explanations when reviewing changes.",
        "MAIN_AVAILABLE",
      );
      await page.evaluate(async (id) => {
        const result = await window.pal.assistants.memory.request(
          id,
          "settings_save",
          { maxRetries: 0 },
        );
        if (!result.ok) throw Error(result.error.message);
      }, first.id);
      rejectMemoryModel = true;
      const region = await openProfile("Memory");
      await region
        .getByRole("button", { name: "Extract now", exact: true })
        .click();
      await expect(region).toContainText(
        "The memory model credentials are unavailable or invalid",
        { timeout: 15000 },
      );
      const before = await page.evaluate(async (id) => {
        const value = await window.pal.assistants.memory.request(
          id,
          "stats_counts",
        );
        if (!value.ok) throw Error(value.error.message);
        return value.value.raw_events;
      }, first.id);
      await shot("05i-memory-authentication-error");
      await region
        .getByRole("button", { name: "Settings", exact: true })
        .click();
      await expect(
        region.getByRole("combobox", { name: "Memory model", exact: true }),
      ).toBeVisible();
      rejectMemoryModel = false;
      await region.getByRole("button", { name: "Retry", exact: true }).click();
      await expect
        .poll(
          async () =>
            page.evaluate(async (id) => {
              const value = await window.pal.assistants.memory.request(
                id,
                "status",
              );
              if (!value.ok) throw Error(value.error.message);
              return value.value;
            }, first.id),
          { timeout: 20000 },
        )
        .toMatchObject({ failed: false, extracting: false });
      await expect(region).not.toContainText(
        "The memory model credentials are unavailable or invalid",
        { timeout: 15000 },
      );
      const after = await page.evaluate(async (id) => {
        const value = await window.pal.assistants.memory.request(
          id,
          "stats_counts",
        );
        if (!value.ok) throw Error(value.error.message);
        return value.value.raw_events;
      }, first.id);
      assert.equal(after, before);
      assert.ok(
        requests.some(
          (entry) =>
            entry.model === "memory-fixture" &&
            entry.query.includes("INPUT (raw events to extract from):"),
        ),
      );
      await shot("05j-memory-retry-recovered");
      await closeProfile();
    },
  );
  await step("another assistant has an isolated memory domain", async () => {
    await page
      .getByRole("button", { name: "New assistant", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "New assistant",
      exact: true,
    });
    await dialog.getByLabel("Name", { exact: true }).fill("Fixture B");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).not.toBeVisible();
    second = (await listAssistants()).find((item) => item.name === "Fixture B");
    assert.ok(second);
    assert.ok(second.workspacePath);
    assert.notEqual(
      await realpath(second.workspacePath),
      await realpath(first.workspacePath),
    );
    await assert.rejects(
      readFile(join(second.workspacePath, "workspace-check.txt"), "utf8"),
      { code: "ENOENT" },
    );
    await expect(page.locator(".topbar")).toContainText("Fixture B");
    await send("fixture:recall concise preference", "MEMORY_EMPTY");
    const loading = await page.evaluate(() => window.__assistantLoadingProbe);
    assert.ok(
      loading.observations > 0,
      "Observed real chat loading transitions",
    );
    assert.equal(
      loading.editableWhileLoading,
      0,
      "Loading chats reject early input until their draft scope is ready",
    );
    assert.deepEqual(await memories(second.id), []);
    const secondPanel = await openWorkspace();
    await expect(
      secondPanel.getByRole("treeitem", {
        name: "workspace-check.txt",
        exact: true,
      }),
    ).toHaveCount(0);
    await focusTestWindow();
    await secondPanel
      .locator(".tree")
      .click({ button: "right", position: { x: 12, y: 20 } });
    await page.getByRole("menuitem", { name: "New file", exact: true }).click();
    const create = page.getByRole("dialog", { name: "New file", exact: true });
    await create.getByLabel("Name", { exact: true }).fill("b-only.txt");
    await create.getByRole("button", { name: "OK", exact: true }).click();
    await expect(
      secondPanel.getByRole("treeitem", { name: "b-only.txt", exact: true }),
    ).toBeVisible();
    assert.equal(
      (await stat(join(second.workspacePath, "b-only.txt"))).isFile(),
      true,
    );
    await assert.rejects(stat(join(first.workspacePath, "b-only.txt")), {
      code: "ENOENT",
    });
    await closeWorkspace();
    await page
      .locator(".mu-assistant-list-item")
      .filter({ hasText: "Fixture A" })
      .click();
    await expect(page.locator(".topbar")).toContainText("Fixture A");
    const firstPanel = await openWorkspace();
    await expect(
      firstPanel.getByRole("treeitem", {
        name: "workspace-check.txt",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      firstPanel.getByRole("treeitem", { name: "b-only.txt", exact: true }),
    ).toHaveCount(0);
    await closeWorkspace();
    await send("fixture:recall concise preference", "MEMORY_RECALLED");
  });
  await step(
    "a contact profile opens the chosen assistant after switching identity",
    async () => {
      const contact = page
        .locator(".mu-assistant-contact")
        .filter({ hasText: "Fixture B" });
      await contact.hover();
      await contact
        .getByRole("button", {
          name: "Assistant profile: Fixture B",
          exact: true,
        })
        .click();
      const region = page.getByRole("region", {
        name: "Assistant profile",
        exact: true,
      });
      await expect(region).toBeVisible();
      await expect(region.getByLabel("Name", { exact: true })).toHaveValue(
        "Fixture B",
      );
      await closeProfile();
      await expect(page.locator(".topbar")).toContainText("Fixture B");
      await assistantContact("Fixture A").click();
      await expect(page.locator(".topbar")).toContainText("Fixture A");
      await expect(
        page.getByRole("textbox", { name: "Message", exact: true }),
      ).toBeEditable();
    },
  );
  await step(
    "profile tasks execute inside the assistant workspace",
    async () => {
      const region = await openProfile("Tasks");
      await expect(
        region
          .locator(".mu-assistant-profile-header")
          .getByRole("button", { name: "New task", exact: true }),
      ).toBeVisible();
      await assertProfileHeaderAlignment(
        region,
        "New task",
        "05a-tasks-alignment",
      );
      await region
        .getByRole("button", { name: "New task", exact: true })
        .click();
      const dialog = page.getByRole("dialog", {
        name: "New task",
        exact: true,
      });
      await dialog.getByLabel("Title", { exact: true }).fill("Workspace task");
      await dialog
        .getByLabel("Instructions", { exact: true })
        .fill("fixture:workspace-task-write");
      await dialog
        .getByRole("button", { name: "Start task", exact: true })
        .click();
      await expect(dialog).not.toBeVisible();
      await expect(region).toContainText("Workspace task");
      await expect
        .poll(
          async () =>
            (await tasks(first.id)).find(
              (task) => task.title === "Workspace task",
            )?.status,
          { timeout: 25_000 },
        )
        .toBe("completed");
      const task = (await tasks(first.id)).find(
        (item) => item.title === "Workspace task",
      );
      const bound = await conversation(task.sessionId);
      assert.equal(
        await realpath(bound.workspaceBinding.path),
        await realpath(first.workspacePath),
      );
      assert.equal(
        await readFile(join(first.workspacePath, "task-workspace.txt"), "utf8"),
        "Written by a detached assistant task\n",
      );
      const item = region
        .locator(".mu-assistant-task-item")
        .filter({ hasText: "Workspace task" });
      await item
        .getByRole("button", { name: "View result", exact: true })
        .click();
      await expect(item).toContainText("TASK_WORKSPACE_WRITTEN");
      await expect(
        item.getByRole("button", { name: "Hide result", exact: true }),
      ).toHaveAttribute("aria-expanded", "true");
      await shot("05a-profile-tasks-light");
      await region
        .getByRole("button", { name: "New task", exact: true })
        .click();
      await dialog
        .getByLabel("Title", { exact: true })
        .fill("Cancelled profile task");
      await dialog
        .getByLabel("Instructions", { exact: true })
        .fill("fixture:slow-task");
      await dialog
        .getByRole("button", { name: "Start task", exact: true })
        .click();
      await expect(dialog).not.toBeVisible();
      await expect
        .poll(
          async () =>
            (await tasks(first.id)).find(
              (task) => task.title === "Cancelled profile task",
            )?.status,
          { timeout: 10_000 },
        )
        .toBe("running");
      await region
        .locator(".mu-assistant-task-item")
        .filter({ hasText: "Cancelled profile task" })
        .getByRole("button", { name: "Stop task", exact: true })
        .click();
      await expect
        .poll(
          async () =>
            (await tasks(first.id)).find(
              (task) => task.title === "Cancelled profile task",
            )?.status,
          { timeout: 10_000 },
        )
        .toBe("cancelled");
      await region
        .getByRole("button", { name: "New task", exact: true })
        .click();
      await dialog
        .getByRole("combobox", { name: "Start", exact: true })
        .click();
      await page
        .getByRole("option", { name: "Scheduled", exact: true })
        .click();
      await expect(
        dialog.getByLabel("Start time", { exact: true }),
      ).toBeVisible();
      await expect(
        dialog.getByLabel("Repeat interval (minutes)", { exact: true }),
      ).toBeVisible();
      await expect(dialog).toContainText(
        "Scheduled tasks run while PAL is open.",
      );
      await shot("05b-task-schedule-light");
      await page.keyboard.press("Escape");
      await expect(dialog).not.toBeVisible();
      await closeProfile();
    },
  );
  await step(
    "failed chat navigation retries its target and preserves the draft",
    async () => {
      const target = await page.evaluate(async (id) => {
        const result = await window.pal.assistants.open(id, { fresh: true });
        if (!result.ok) throw Error(result.error.message);
        return result.value;
      }, first.id);
      await application.evaluate(({ ipcMain }, id) => {
        const original = ipcMain._invokeHandlers.get("conversations:get");
        ipcMain.removeHandler("conversations:get");
        globalThis.__assistantConversationFault = { id, blocked: true };
        ipcMain.handle("conversations:get", (event, sessionId) => {
          const fault = globalThis.__assistantConversationFault;
          if (fault.blocked && sessionId === fault.id)
            return {
              ok: false,
              error: {
                code: "CONNECTION_FAILED",
                source: "fixture.conversations",
                message: "Fixture chat unavailable",
                retryable: true,
              },
            };
          return original(event, sessionId);
        });
      }, target.id);
      await assistantContact("Fixture A").click();
      await expect(page.locator(".app-error")).toBeVisible();
      await expect(
        page.getByRole("textbox", { name: "Message", exact: true }),
      ).not.toBeEditable();
      await application.evaluate(() => {
        globalThis.__assistantConversationFault.blocked = false;
      });
      await dismissOperationError();
      await page
        .getByRole("button", { name: "Reload conversations", exact: true })
        .click();
      const input = page.getByRole("textbox", { name: "Message", exact: true });
      await expect(input).toBeEditable();
      await expect(page.locator(".app-error")).toHaveCount(0);
      await input.fill("Unsent draft after recovery");
      await assistantContact("Fixture B").click();
      await expect(page.locator(".topbar")).toContainText("Fixture B");
      await expect(input).toBeEditable();
      await expect(input).not.toHaveValue("Unsent draft after recovery");
      await assistantContact("Fixture A").click();
      await expect(page.locator(".topbar")).toContainText("Fixture A");
      await expect(input).toBeEditable();
      await expect(input).toHaveValue("Unsent draft after recovery");
      await input.fill("");
    },
  );
  await step(
    "detached task runs while the main chat remains usable",
    async () => {
      await send("fixture:task-start", "TASK_CREATED");
      await expect
        .poll(
          async () =>
            (await tasks(first.id)).find(
              (task) => task.title === "Slow fixture",
            )?.status,
          { timeout: 10_000 },
        )
        .toBe("running");
      await send("fixture:ping during slow task", "MAIN_AVAILABLE");
      assert.ok(
        !slowFinishedAt,
        "Main chat finishes before the detached task does",
      );
      await expect
        .poll(
          async () =>
            (await tasks(first.id)).find(
              (task) => task.title === "Slow fixture",
            )?.status,
          { timeout: 20_000 },
        )
        .toBe("completed");
      const task = (await tasks(first.id)).find(
        (task) => task.title === "Slow fixture",
      );
      await expect
        .poll(
          async () =>
            (await conversation(task.originSessionId)).messages.filter(
              (message) => message.id === task.deliveryMessageId,
            ).length,
          { timeout: 10_000 },
        )
        .toBe(1);
      const taskChat = await conversation(task.sessionId);
      assert.ok(
        (await conversation(task.originSessionId)).messages.some((message) =>
          message.content.includes("MAIN_AVAILABLE"),
        ),
        "Task delivery preserves the completed main-chat reply",
      );
      assert.equal(taskChat.assistant.kind, "task");
      assert.ok(
        !(await conversations(first.id)).some(
          (entry) => entry.id === task.sessionId,
        ),
      );
      await expect(
        page
          .locator(".message-row.assistant")
          .filter({ hasText: "SLOW_TASK_RESULT" }),
      ).toBeVisible();
      await shot("06-task-return-light");
    },
  );
  await step(
    "configured child agents execute through the delegate tool",
    async () => {
      const catalog = await page.evaluate(async () => {
        const result = await window.pal.executors.list("independent");
        if (!result.ok) throw Error(result.error.message);
        return result.value;
      });
      const child = catalog.items.find(
        (item) =>
          item.kind === "agent" &&
          item.reference.source !== first.executor.source,
      );
      assert.ok(
        child,
        "The enabled ordinary-agent source supplies a real child role",
      );
      await page.evaluate(
        async ({ id, ref }) => {
          const result = await window.pal.assistants.update({
            id,
            childAgents: [ref],
          });
          if (!result.ok) throw Error(result.error.message);
        },
        { id: first.id, ref: child.reference },
      );
      await send("fixture:delegate", "DELEGATE_DONE");
      assert.ok(
        requests.some((entry) => entry.query.includes("fixture:child-task")),
        "A real child model request was issued",
      );
      const childConversations = await page.evaluate(async () => {
        const result = await window.pal.conversations.list("independent");
        if (!result.ok) throw Error(result.error.message);
        return result.value.filter((entry) => entry.delegationSource);
      });
      assert.ok(
        childConversations.length > 0,
        "The child transcript persists behind the ordinary conversation API",
      );
      const childConversation = await conversation(
        childConversations.at(-1).id,
      );
      assert.equal(childConversation.assistant.id, first.id);
      assert.equal(
        await realpath(childConversation.workspaceBinding.path),
        await realpath(first.workspacePath),
      );
    },
  );
  await step("light, dark and narrow surfaces remain usable", async () => {
    await assertLayout();
    await page
      .getByRole("button", { name: "Account menu", exact: true })
      .click();
    await page
      .getByRole("menuitem", { name: "Appearance", exact: true })
      .hover();
    await page
      .getByRole("menuitem", { name: "Color mode", exact: true })
      .hover();
    await page.getByRole("menuitem", { name: "Dark", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await openProfile();
    await shot("07-settings-dark");
    await openProfile("Memory");
    await shot("08-memory-dark");
    for (const section of ["Subagents", "Tools", "Tasks", "Workspace"]) {
      await openProfile(section);
      await assertLayout();
      await shot(`08-profile-${section.toLowerCase()}-dark`);
    }
    await closeProfile();
    await viewport(760, 760);
    await page.waitForTimeout(300);
    await assertLayout();
    await shot("09-assistant-narrow-dark");
    await page.locator(".mu-model-selector-trigger").click();
    await expect(page.locator(".mu-model-selector-popover")).toBeVisible();
    await shot("09a-model-menu-narrow-dark");
    await page.keyboard.press("Escape");
    await openProfile("Memory");
    await shot("10-memory-narrow-dark");
    await assertLayout();
    await openProfile();
    await shot("10a-settings-narrow-dark");
    await assertLayout();
    await closeProfile();
    await showHistory();
    await expect(
      page.getByRole("menu", { name: "Chat history", exact: true }),
    ).toBeVisible();
    await shot("10b-history-narrow-dark");
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("menu", { name: "Chat history", exact: true }),
    ).not.toBeVisible();
    await viewport(1180, 820);
  });
  await step(
    "queued tasks and memory recover after restarting isolated Electron",
    async () => {
      const current = (await listAssistants()).find(
        (item) => item.id === first.id,
      );
      scheduled = await page.evaluate(
        async ({ id, sessionId, profileId }) => {
          const result = await window.pal.assistants.startTask({
            assistantId: id,
            originSessionId: sessionId,
            title: "Restart fixture",
            prompt: "fixture:scheduled-task",
            selection: {
              profileId,
              model: "assistant-fixture",
              reasoningEffort: "default",
            },
            at: new Date(Date.now() + 15_000).toISOString(),
          });
          if (!result.ok) throw Error(result.error.message);
          return result.value;
        },
        {
          id: first.id,
          sessionId: current.mainSessionId,
          profileId: profile.id,
        },
      );
      assert.equal(scheduled.status, "queued");
      await application.close();
      application = undefined;
      await launch();
      await expect(page.locator(".mu-assistant-mode-switch")).toContainText(
        "Assistants",
      );
      await expect(page.locator(".topbar")).toContainText("Fixture A");
      await memoryOff();
      const restored = (await listAssistants()).find(
        (item) => item.id === first.id,
      );
      assert.equal(
        await realpath(restored.workspacePath),
        await realpath(first.workspacePath),
      );
      assert.match(
        await readFile(
          join(restored.workspacePath, "workspace-check.txt"),
          "utf8",
        ),
        /Edited in the workspace UI/,
      );
      assert.equal(
        await readFile(
          join(restored.workspacePath, "task-workspace.txt"),
          "utf8",
        ),
        "Written by a detached assistant task\n",
      );
      await send("fixture:recall after restart", "MEMORY_RECALLED");
      await expect
        .poll(
          async () =>
            (await tasks(first.id)).find((task) => task.id === scheduled.id)
              ?.status,
          { timeout: 30_000 },
        )
        .toBe("completed");
      await expect
        .poll(
          async () =>
            (await conversation(scheduled.originSessionId)).messages.filter(
              (message) => message.id === scheduled.deliveryMessageId,
            ).length,
          { timeout: 10_000 },
        )
        .toBe(1);
      await application.close();
      application = undefined;
      await launch();
      await expect
        .poll(
          async () =>
            (await conversation(scheduled.originSessionId)).messages.filter(
              (message) => message.id === scheduled.deliveryMessageId,
            ).length,
          { timeout: 10_000 },
        )
        .toBe(1);
      await shot("11-restart-persisted-dark");
    },
  );
  await step(
    "project mode excludes assistant chats and restores the original project conversation",
    async () => {
      await mode("Projects");
      await expect(
        page
          .locator(".message-row.assistant")
          .filter({ hasText: "PROJECT_REPLY" }),
      ).toBeVisible();
      const rootText = await page.locator(".app-sidebar").innerText();
      assert.ok(!rootText.includes("Fixture A"));
      assert.ok(!rootText.includes("Fixture B"));
      assert.equal(
        (await page.evaluate(() => window.pal.projects.list())).activeId,
        legacyProjectId,
      );
      await shot("12-project-restored-dark");
      await assertLayout();
    },
  );
  await step(
    "Chinese assistant settings and memory use the shared locale",
    async () => {
      await mode("Assistants");
      await expect(page.locator(".topbar")).toContainText("Fixture A");
      const before = requests.length;
      await page
        .getByRole("button", { name: "Account menu", exact: true })
        .click();
      await page
        .getByRole("menuitem", { name: "Appearance", exact: true })
        .hover();
      await page
        .getByRole("menuitem", { name: "Language", exact: true })
        .hover();
      await page
        .getByRole("menuitem", { name: "简体中文", exact: true })
        .click();
      await expect(page.locator(".mu-assistant-mode-switch")).toContainText(
        "助理",
      );
      await failNextAssistantList();
      await page.evaluate(async (id) => {
        const result = await window.pal.assistants.update({
          id,
          name: "Fixture A",
        });
        if (!result.ok) throw Error(result.error.message);
      }, first.id);
      const failure = page.locator(".mu-assistant-list-error");
      await expect(failure).toContainText("无法加载助理，请重试。");
      const dismiss = page.getByRole("button", {
        name: "关闭提示",
        exact: true,
      });
      if (await dismiss.isVisible()) await dismiss.click();
      await shot("13a-assistant-retry-zh-dark");
      await failure.getByRole("button", { name: "重试", exact: true }).click();
      await expect(failure).toHaveCount(0);
      const settings = await openProfile("个人档案", true);
      await expect(settings.getByLabel("名称", { exact: true })).toHaveValue(
        "Fixture A",
      );
      await expect(
        settings.getByLabel("长期指令", { exact: true }),
      ).toHaveValue("PAL_E2E_DEFAULT_V2");
      await expect(
        settings.getByRole("button", { name: "保存", exact: true }),
      ).toBeVisible();
      await shot("13-settings-zh-dark");
      for (const section of ["子智能体", "工具", "任务", "工作区"]) {
        await openProfile(section, true);
        await assertLayout();
      }
      const memory = await openProfile("记忆", true);
      await memory.getByRole("tab", { name: "记忆库", exact: true }).click();
      await memory.getByRole("tab", { name: "列表视图", exact: true }).click();
      await expect(
        memory.getByRole("button", { name: "添加记忆", exact: true }),
      ).toBeVisible();
      await expect(memory).toContainText("偏好");
      await expect(memory).toContainText("I prefer concise summaries");
      await shot("14-memory-zh-dark");
      await closeProfile(true);
      await page.getByRole("button", { name: "账户菜单", exact: true }).click();
      await page.getByRole("menuitem", { name: "外观", exact: true }).hover();
      await page.getByRole("menuitem", { name: "语言", exact: true }).hover();
      await page
        .getByRole("menuitem", { name: "English", exact: true })
        .click();
      await expect(page.locator(".mu-assistant-mode-switch")).toContainText(
        "Assistants",
      );
      assert.equal(
        requests.length,
        before,
        "Changing the locale and opening dialogs sends no model request",
      );
    },
  );
  await step(
    "deleting the selected assistant opens a fallback and empty state stays actionable",
    async () => {
      await page.evaluate(async (id) => {
        const result = await window.pal.assistants.remove(id);
        if (!result.ok) throw Error(result.error.message);
      }, first.id);
      const remaining = await listAssistants();
      assert.ok(remaining.length > 0);
      await expect(page.locator(".topbar")).toContainText(remaining[0].name);
      await expect(
        page.getByRole("textbox", { name: "Message", exact: true }),
      ).toBeEditable();
      await expect(assistantContact("Fixture A")).toHaveCount(0);
      for (const item of remaining)
        await page.evaluate(async (id) => {
          const result = await window.pal.assistants.remove(id);
          if (!result.ok) throw Error(result.error.message);
        }, item.id);
      await expect(page.locator(".mu-assistant-empty")).toHaveText(
        "No assistants yet",
      );
      await page
        .getByRole("button", { name: "New assistant", exact: true })
        .click();
      await expect(
        page.getByRole("dialog", { name: "New assistant", exact: true }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await assertLayout();
      await shot("15-no-assistants-dark");
    },
  );
  assert.deepEqual(errors, []);
  console.log(`PASS: ${checks.length} assistant desktop acceptance checks`);
} catch (error) {
  await writeFile(
    join(artifacts, "failure-interactions.json"),
    JSON.stringify(
      (await page
        ?.evaluate(() => window.pal.publicHost.list())
        .catch(() => [])) ?? [],
      null,
      2,
    ),
  );
  await writeFile(
    join(artifacts, "renderer-errors.json"),
    JSON.stringify(rendererLogs, null, 2),
  );
  await writeFile(join(artifacts, "failure.txt"), String(error.stack ?? error));
  await page
    ?.screenshot({ path: join(artifacts, "failure.png") })
    .catch(() => {});
  await writeFile(
    join(artifacts, "failure-dom.txt"),
    (await page
      ?.locator("body")
      .innerText()
      .catch(() => "")) ?? "",
  );
  throw error;
} finally {
  await application?.close().catch(() => {});
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      {
        data,
        artifacts,
        checks,
        errors,
        requests,
        tokenParameterCorrections,
        model:
          "local controlled SSE fixture; no external model or real credentials",
      },
      null,
      2,
    ),
  );
  console.log(`Assistant desktop evidence: ${artifacts}`);
}
