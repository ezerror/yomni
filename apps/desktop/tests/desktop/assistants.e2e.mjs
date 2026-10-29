import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { bundledPluginPath } from "./bundled-plugins.mjs";
import { enableDefaultAgent } from "./agent-runtime.mjs";
import { setupAdministrator, workspacePage } from "./account-pages.mjs";

const data = await mkdtemp(join(tmpdir(), "pal-assistants-desktop-"));
const artifacts = resolve("artifacts/desktop", `assistants-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
const enabled = new Set(["pal.default-agent", "pal.agents", "pal.interaction"]);
const defaultConfig = (
  await readFile(resolve("config/default.yml"), "utf8")
).replace(
  /^(\s+)(pal\.[\w.-]+): \{ enabled: (?:true|false) \}$/gm,
  (_match, indent, id) => `${indent}${id}: { enabled: ${enabled.has(id)} }`,
);
const config = join(data, "fixture-default.yml");
await writeFile(config, defaultConfig);

const errors = [];
const checks = [];
const requests = [];
let application;
let page;
let slowFinishedAt;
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
  const results = input.messages
    .slice(userIndex + 1)
    .filter((message) => message.role === "tool");
  const system = input.messages
    .filter((message) => message.role === "system")
    .map(text)
    .join("\n");
  requests.push({
    at: Date.now(),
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
  if (query.startsWith("[Subagent report:")) {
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
  application = await electron.launch({
    args: [
      "--disable-gpu",
      "--no-sandbox",
      resolve("tests/desktop/bootstrap.mjs"),
    ],
    env,
  });
  const logs = [];
  application.process().stderr.on("data", (chunk) => logs.push(String(chunk)));
  application.process().stdout.on("data", (chunk) => logs.push(String(chunk)));
  application.process().once("exit", () => {
    void writeFile(
      join(artifacts, `electron-${Date.now()}.log`),
      logs.join(""),
    );
  });
  page = await application.firstWindow({ timeout: 30_000 });
  await page.waitForFunction(() => Boolean(window.pal?.userAccounts));
  const session = await page.evaluate(() => window.pal.userAccounts.session());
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
  await page.waitForFunction(() => Boolean(window.pal?.assistants));
  return page;
}
async function step(name, operation) {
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
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(input).toBeEditable();
  await input.fill(message);
  await expect(input).toHaveValue(message);
  await page.getByRole("button", { name: "Send", exact: true }).click();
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
async function newChat() {
  await page
    .getByRole("button", { name: "New conversation", exact: true })
    .first()
    .click();
  await expect(page.locator(".message-row.user")).toHaveCount(0);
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
try {
  await launch();
  await enableDefaultAgent(application, page);
  const profile = await page.evaluate(async (baseUrl) => {
    const profile = await window.pal.models.saveProfile({
      name: "Assistant fixture",
      protocol: "openai-chat",
      baseUrl,
      defaultModel: "assistant-fixture",
      models: ["assistant-fixture"],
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
  await failNextAssistantList();
  await page.reload();
  await page.evaluate(() => {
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
    new MutationObserver(inspect).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-busy", "disabled", "contenteditable"],
    });
    inspect();
  });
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
      await mode("Projects");
    },
  );
  await step("legacy project mode remains usable", async () => {
    await expect(page.locator(".mu-assistant-mode-switch")).toContainText(
      "Projects",
    );
    await send("fixture:legacy-project", "PROJECT_REPLY");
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
      await shot("02-create-settings-light");
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      await expect(dialog).not.toBeVisible();
      await expect(page.locator(".topbar")).toContainText("Fixture A");
      first = (await listAssistants()).find(
        (item) => item.name === "Fixture A",
      );
      assert.ok(first);
      await memoryOff();
      await send("fixture:prompt", "PROMPT_V1");
      originalChat = (await conversations(first.id))[0];
      assert.equal(originalChat.assistant.kind, "chat");
      await shot("03-assistant-chat-light");
    },
  );
  await step("settings affect the next turn in an existing chat", async () => {
    await page
      .getByRole("button", { name: "Assistant settings", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Assistant settings",
      exact: true,
    });
    await dialog
      .getByLabel("Standing instructions", { exact: true })
      .fill("PAL_E2E_DEFAULT_V2");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await send("fixture:prompt updated", "PROMPT_V2");
    const request = requests
      .filter((entry) => entry.query.includes("fixture:prompt updated"))
      .at(-1);
    assert.ok(request.system.includes("PAL_E2E_DEFAULT_V2"));
    assert.ok(!request.system.includes("PAL_E2E_DEFAULT_V1"));
  });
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
      await send("fixture:recall concise preference", "MEMORY_RECALLED");
      assert.ok((await conversations(first.id)).length >= 2);
      await page
        .getByRole("button", { name: "Chat history", exact: true })
        .click();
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
    "memory dialog supports add, edit, delete and Escape",
    async () => {
      await page
        .getByRole("button", { name: "Assistant memory", exact: true })
        .click();
      const dialog = page.getByRole("dialog", {
        name: "Assistant memory",
        exact: true,
      });
      await dialog
        .getByRole("button", { name: "Add memory", exact: true })
        .click();
      await dialog
        .getByLabel("Memory", { exact: true })
        .fill("Manual fixture fact");
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      const entry = dialog
        .locator(".mu-assistant-memory-entry")
        .filter({ hasText: "Manual fixture fact" });
      await expect(entry).toBeVisible();
      await entry
        .getByRole("button", { name: "Edit memory", exact: true })
        .click();
      await dialog
        .getByLabel("Memory", { exact: true })
        .fill("Updated fixture fact");
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      const updated = dialog
        .locator(".mu-assistant-memory-entry")
        .filter({ hasText: "Updated fixture fact" });
      await expect(updated).toBeVisible();
      await shot("05-memory-light");
      await updated
        .getByRole("button", { name: "Remove memory", exact: true })
        .click();
      await expect(updated).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(dialog).not.toBeVisible();
      assert.ok(
        !(await memories(first.id)).some((entry) =>
          entry.text.includes("fixture fact"),
        ),
      );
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
    await page
      .locator(".mu-assistant-list-item")
      .filter({ hasText: "Fixture A" })
      .click();
    await expect(page.locator(".topbar")).toContainText("Fixture A");
    await send("fixture:recall concise preference", "MEMORY_RECALLED");
  });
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
      await page
        .getByRole("button", { name: "Fixture A", exact: true })
        .click();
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
      await page
        .getByRole("button", { name: "Fixture B", exact: true })
        .click();
      await expect(page.locator(".topbar")).toContainText("Fixture B");
      await expect(input).toBeEditable();
      await expect(input).not.toHaveValue("Unsent draft after recovery");
      await page
        .getByRole("button", { name: "Fixture A", exact: true })
        .click();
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
      if (!child) {
        checks.push("child agent skipped: no installed ordinary agent source");
        return;
      }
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
    await page
      .getByRole("button", { name: "Assistant settings", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "Assistant settings", exact: true }),
    ).toBeVisible();
    await shot("07-settings-dark");
    await page.keyboard.press("Escape");
    await page
      .getByRole("button", { name: "Assistant memory", exact: true })
      .click();
    await shot("08-memory-dark");
    await page.keyboard.press("Escape");
    await viewport(760, 760);
    await page.waitForTimeout(300);
    await assertLayout();
    await shot("09-assistant-narrow-dark");
    await page
      .getByRole("button", { name: "Assistant memory", exact: true })
      .click();
    await shot("10-memory-narrow-dark");
    await assertLayout();
    await page.keyboard.press("Escape");
    await page
      .getByRole("button", { name: "Assistant settings", exact: true })
      .click();
    await shot("10a-settings-narrow-dark");
    await assertLayout();
    await page.keyboard.press("Escape");
    await page
      .getByRole("button", { name: "Chat history", exact: true })
      .click();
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
      await page.getByRole("button", { name: "助理设置", exact: true }).click();
      const settings = page.getByRole("dialog", {
        name: "助理设置",
        exact: true,
      });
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
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "助理记忆", exact: true }).click();
      const memory = page.getByRole("dialog", {
        name: "助理记忆",
        exact: true,
      });
      await expect(
        memory.getByRole("button", { name: "添加记忆", exact: true }),
      ).toBeVisible();
      await expect(memory).toContainText("偏好");
      await expect(memory).toContainText("I prefer concise summaries");
      await shot("14-memory-zh-dark");
      await page.keyboard.press("Escape");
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
      await expect(
        page.getByRole("button", { name: "Fixture A", exact: true }),
      ).toHaveCount(0);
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
        model:
          "local controlled SSE fixture; no external model or real credentials",
      },
      null,
      2,
    ),
  );
  console.log(`Assistant desktop evidence: ${artifacts}`);
}
