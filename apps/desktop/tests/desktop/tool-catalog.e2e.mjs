import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { workspacePage } from "./account-pages.mjs";
import { enableDefaultAgent } from "./agent-runtime.mjs";

const artifacts = resolve("artifacts/desktop", `tool-catalog-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
const data = await mkdtemp(join(artifacts, "profile-"));
const requests = [],
  executions = [],
  errors = [];
let target, resident, initialResidents;
const server = createServer(async (request, response) => {
  if (request.method !== "POST")
    return void response
      .writeHead(request.method === "DELETE" ? 200 : 405)
      .end();
  try {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    if (request.url.startsWith("/mcp")) {
      if (body.id === undefined) return void response.writeHead(202).end();
      let result;
      if (body.method === "initialize")
        result = {
          protocolVersion: "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: "catalog-fixture", version: "1" },
        };
      else if (body.method === "tools/list")
        result = {
          tools: Array.from(
            { length: request.url === "/mcp" ? 100 : 98 },
            (_, position) => {
              const index = position + (request.url === "/mcp" ? 0 : 100);
              return {
                name: `fixture_${String(index).padStart(3, "0")}`,
                title: `Fixture ${String(index).padStart(3, "0")}`,
                description: `Fixture capability ${index}`,
                inputSchema: {
                  type: "object",
                  required: ["value"],
                  properties: { value: { type: "number" } },
                },
              };
            },
          ),
        };
      else if (body.method === "tools/call") {
        executions.push(body.params);
        result = {
          content: [
            {
              type: "text",
              text: JSON.stringify({ found: body.params.arguments.value }),
            },
          ],
        };
      } else result = {};
      response.writeHead(200, { "content-type": "application/json" });
      return void response.end(
        JSON.stringify({ jsonrpc: "2.0", id: body.id, result }),
      );
    }
    assert.equal(request.url, "/model/chat/completions");
    assert.equal(body.tools.length, initialResidents.length + 3);
    const names = body.tools.map((tool) => tool.function.name);
    assert(names.includes(resident));
    assert(names.includes("yomni_tool_search"));
    assert(names.includes("yomni_tool_call"));
    for (const id of initialResidents) assert(names.includes(id));
    assert(!JSON.stringify(body.tools).includes("Fixture capability 197"));
    const stage = requests.length % 3;
    requests.push(body);
    const call =
      stage === 0
        ? {
            name: "yomni_tool_search",
            arguments: JSON.stringify({ query: target }),
          }
        : {
            name: "yomni_tool_call",
            arguments: JSON.stringify({ tool: target, input: { value: 197 } }),
          };
    if (stage === 1)
      assert(JSON.stringify(body.messages).includes("Fixture capability 197"));
    response.writeHead(200, { "content-type": "text/event-stream" });
    const delta =
      stage === 2
        ? { content: "TOOL_CATALOG_OK" }
        : {
            tool_calls: [
              {
                index: 0,
                id: `call_${requests.length}`,
                type: "function",
                function: call,
              },
            ],
          };
    response.end(
      `data: ${JSON.stringify({ choices: [{ delta, finish_reason: stage === 2 ? "stop" : "tool_calls" }] })}\n\ndata: [DONE]\n\n`,
    );
  } catch (error) {
    errors.push(String(error));
    response.writeHead(500).end(String(error));
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${server.address().port}`;
const env = {
  ...process.env,
  YOMNI_DATA_DIR: data,
  YOMNI_TEST_DATA: data,
  ELECTRON_RENDERER_URL: "",
  YOMNI_DEFAULT_CONFIG: resolve("config/default.yml"),
};
delete env.ELECTRON_RUN_AS_NODE;
let app, page;
const launch = async () => {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env,
  });
};
const attach = async () => {
  page = await workspacePage(app);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
};
const choose = async (label, option) => {
  const combo = page.getByRole("combobox", { name: label, exact: true });
  await combo.click();
  await page.getByRole("option", { name: option, exact: true }).click();
  await expect(combo).toHaveText(option);
};
const openCatalog = async () => {
  await page.locator('[data-workbench-id="connectors"]').click();
  const scope = page.getByRole("combobox", { name: "管理范围", exact: true });
  if ((await scope.textContent()) !== "所有工作区") {
    await scope.click();
    await page.getByRole("option", { name: "所有工作区", exact: true }).click();
  }
  await page.getByRole("tab", { name: /已添加/ }).click();
  await page
    .locator(".connector-settings article")
    .filter({ hasText: "Tool catalog fixture" })
    .getByRole("button", { name: /Tool catalog fixture/ })
    .click();
};
const run = async (sessionId, profileId) =>
  page.evaluate(
    async ({ sessionId, profileId }) => {
      return new Promise(async (resolve, reject) => {
        const timer = setTimeout(() => {
          off();
          reject(new Error("Catalog run timed out"));
        }, 30000);
        const off = window.yomni.runs.onEvent((event) => {
          if (event.sessionId !== sessionId) return;
          if (event.type === "run.completed" || event.type === "run.failed") {
            clearTimeout(timer);
            off();
            event.type === "run.failed"
              ? reject(new Error(event.message))
              : resolve(event.message);
          }
        });
        try {
          const result = await window.yomni.runs.start({
            sessionId,
            projectId: "default",
            content: "Use the last fixture capability.",
            selection: { profileId, model: "fixture", reasoningEffort: "none" },
          });
          if (!result.ok) {
            clearTimeout(timer);
            off();
            reject(new Error(result.error.message));
          }
        } catch (error) {
          clearTimeout(timer);
          off();
          reject(error);
        }
      });
    },
    { sessionId, profileId },
  );
try {
  await launch();
  const account = await app.firstWindow();
  await account.waitForFunction(() => !!window.yomni?.userAccounts);
  await account.evaluate(() =>
    window.yomni.userAccounts.setup({
      username: "tool-catalog-test",
      displayName: "Catalog acceptance",
      password: "isolated-tool-catalog-123",
    }),
  );
  await attach();
  await enableDefaultAgent(app, page);
  // Development directory imports still use the production permission approval flow.
  // Packaged first-party sources are trusted by the product's existing bundled-source policy.
  await app.evaluate(({ dialog }) => {
    globalThis.__toolOriginalDialog = dialog.showMessageBox;
    dialog.showMessageBox = async () => ({
      response: 1,
      checkboxChecked: false,
    });
  });
  try {
    await page.evaluate(async () => {
      for (const id of [
        "yomni.filesystem",
        "yomni.search",
        "yomni.terminal",
        "yomni.interaction",
        "yomni.todo",
        "yomni.websearch",
      ]) {
        const ticket = await window.yomni.plugins.prepareEnable(id, true);
        if (!ticket.ok) throw new Error(ticket.error.message);
        await window.yomni.plugins.setEnabled(id, true, ticket.value.token);
      }
    });
  } finally {
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = globalThis.__toolOriginalDialog;
      delete globalThis.__toolOriginalDialog;
    });
  }
  initialResidents = await page.evaluate(async () =>
    (await window.yomni.tools.settings()).tools
      .filter((tool) => !tool.managed && tool.loadingMode === "resident")
      .map((tool) => tool.definition.id),
  );
  assert.deepEqual(
    [...initialResidents].sort(),
    [
      "filesystem_read",
      "filesystem_create",
      "filesystem_replace_edit",
      "glob_files",
      "grep_search",
      "terminal_execute",
      "terminal_session",
      "ask_user_question",
      "todo_manage",
      "web_search",
      "web_fetch",
    ].sort(),
  );
  const catalog = await page.evaluate(async (base) => {
    await window.yomni.mcp.save({
      name: "Tool catalog fixture",
      transport: "http",
      url: `${base}/mcp`,
    });
    const server = (await window.yomni.mcp.list()).find(
      (item) => item.name === "Tool catalog fixture",
    );
    await window.yomni.mcp.connect(server.id, { projectId: null });
    await window.yomni.mcp.save({
      name: "Tool catalog extra",
      transport: "http",
      url: `${base}/mcp-extra`,
    });
    const extra = (await window.yomni.mcp.list()).find(
      (item) => item.name === "Tool catalog extra",
    );
    await window.yomni.mcp.connect(extra.id, { projectId: null });
    const snapshot = await window.yomni.tools.settings();
    return {
      id: server.id,
      tools: snapshot.tools.filter(
        (tool) => tool.owner === server.id || tool.owner === extra.id,
      ),
    };
  }, base);
  assert.equal(catalog.tools.length, 198);
  const ids = catalog.tools.map((tool) => tool.definition.id);
  target = ids[197];
  resident = ids[0];
  const title = catalog.tools[0].definition.title;
  await openCatalog();
  await expect(
    page.getByRole("combobox", { name: title, exact: true }),
  ).toHaveText("按需");
  await choose(title, "关闭");
  await choose(title, "常驻");
  await choose(title, "按需");
  await choose(title, "常驻");
  const remaining = 32 - initialResidents.length;
  await page.evaluate(
    async (ids) => window.yomni.tools.setLoadingMode(ids, "resident"),
    ids.slice(1, remaining),
  );
  await page.reload();
  await openCatalog();
  const nextTitle = catalog.tools[remaining].definition.title;
  await page.getByRole("combobox", { name: nextTitle, exact: true }).click();
  await expect(page.getByRole("option", { name: /^常驻/ })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await page.keyboard.press("Escape");
  const rejected = await page.evaluate(async (id) => {
    try {
      await window.yomni.tools.setLoadingMode([id], "resident");
      return false;
    } catch (error) {
      return String(error).includes("TOOL_RESIDENT_LIMIT");
    }
  }, ids[remaining]);
  assert(rejected);
  for (const theme of ["light", "dark"]) {
    await page.evaluate(
      (mode) =>
        localStorage.setItem(
          "yomni.theme",
          JSON.stringify({ mode, lightThemeId: "yomni", darkThemeId: "yomni" }),
        ),
      theme,
    );
    await page.reload();
    await page.locator('[data-workbench-id="connectors"]').click();
    await page.getByRole("combobox", { name: "管理范围", exact: true }).click();
    await page.getByRole("option", { name: "所有工作区", exact: true }).click();
    await page.getByRole("tab", { name: /已添加/ }).click();
    await page.screenshot({
      path: join(artifacts, `list-${theme}.png`),
      animations: "disabled",
    });
    await page
      .locator(".connector-settings article")
      .filter({ hasText: "Tool catalog fixture" })
      .getByRole("button", { name: /Tool catalog fixture/ })
      .click();
    await page.getByRole("combobox", { name: nextTitle, exact: true }).click();
    await page.screenshot({
      path: join(artifacts, `menu-${theme}.png`),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
  }
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await page.reload();
  await page.locator('[data-workbench-id="connectors"]').click();
  await page
    .getByRole("combobox", { name: "Manage scope", exact: true })
    .click();
  await page
    .getByRole("option", { name: "All workspaces", exact: true })
    .click();
  await page.getByRole("tab", { name: /Added/ }).click();
  await page
    .locator(".connector-settings article")
    .filter({ hasText: "Tool catalog fixture" })
    .getByRole("button", { name: /Tool catalog fixture/ })
    .click();
  await page.getByRole("combobox", { name: nextTitle, exact: true }).click();
  await expect(
    page.getByRole("option", { name: "Resident (32 max)", exact: true }),
  ).toHaveAttribute("aria-disabled", "true");
  await page.screenshot({
    path: join(artifacts, "menu-english.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await page.reload();
  await openCatalog();
  await page.setViewportSize({ width: 760, height: 800 });
  await page.getByRole("combobox", { name: title, exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.screenshot({
    path: join(artifacts, "narrow-menu.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  );
  await page.evaluate(async (ids) => {
    await window.yomni.tools.setLoadingMode(ids.slice(1, 32), "on-demand");
    await window.yomni.tools.setLoadingMode([ids[2]], "off");
    await window.yomni.approvals.setMode("full");
  }, ids);
  const saved = await page.evaluate(async (base) => {
    const conversation = await window.yomni.conversations.create("default");
    if (!conversation.ok) throw new Error(conversation.error.message);
    const profile = await window.yomni.models.saveProfile({
      name: "Catalog fixture",
      protocol: "openai-chat",
      baseUrl: `${base}/model`,
      apiKey: "fixture",
      defaultModel: "fixture",
      models: ["fixture"],
      enabled: true,
    });
    return { sessionId: conversation.value.id, profileId: profile.id };
  }, base);
  assert.equal(
    (await run(saved.sessionId, saved.profileId)).content,
    "TOOL_CATALOG_OK",
  );
  await app.close();
  await launch();
  await attach();
  const settings = await page.evaluate(() => window.yomni.tools.settings());
  assert.equal(
    settings.tools.find((tool) => tool.definition.id === resident)?.loadingMode,
    "resident",
  );
  assert.equal(
    settings.tools.find((tool) => tool.definition.id === ids[2])?.loadingMode,
    "off",
  );
  assert.equal(
    settings.tools.find((tool) => tool.definition.id === target)?.loadingMode,
    "on-demand",
  );
  assert.equal(
    (await run(saved.sessionId, saved.profileId)).content,
    "TOOL_CATALOG_OK",
  );
  const history = await page.evaluate(
    async (id) => (await window.yomni.conversations.get(id)).value,
    saved.sessionId,
  );
  const calls = history.messages.flatMap((message) => message.toolCalls ?? []);
  assert.equal(calls.filter((call) => call.name === target).length, 2);
  assert.equal(calls.filter((call) => call.name === "yomni_tool_call").length, 0);
  assert.deepEqual(
    executions.map((call) => call.name),
    ["fixture_197", "fixture_197"],
  );
  assert.deepEqual(errors, []);
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      {
        requests,
        executions,
        history,
        errors,
        restarted: true,
        toolCount: 198,
        initialResidents,
        residentLimit: settings.residentLimit,
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({
      artifacts,
      requests: requests.length,
      executions: executions.length,
      restarted: true,
      errors,
    }),
  );
} finally {
  await app?.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}
