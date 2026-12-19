import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import {
  nativeContributionCall,
  nativeServiceCall,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = join(host, "artifacts/desktop", `side-chats-${Date.now()}`);
const profile = join(artifacts, "profile");
await mkdir(profile, { recursive: true });
console.log(artifacts);
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
const configPath = join(artifacts, "config.yml");
await writeFile(configPath, stringify(config));
const requests = new Map();
const codexQuestion = "Codex side chat context check";
let codexHistory;
const finishParent = Promise.withResolvers();
const requestCancelled = Promise.withResolvers();
const server = createServer(async (request, response) => {
  if (request.url === "/v1/models") {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ data: [{ id: "side-chat-model" }] }));
    return;
  }
  if (request.url !== "/v1/chat/completions") {
    response.writeHead(404).end();
    return;
  }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const { messages } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const content = messages
    .filter((item) => item.role === "user")
    .at(-1)?.content;
  const latest =
    typeof content === "string"
      ? content
      : (content ?? []).map((part) => part.text ?? "").join("\n");
  const prompt = latest.includes(codexQuestion) ? codexQuestion : latest;
  if (prompt === codexQuestion) {
    const historyFile = latest.match(
      /history for this turn: ("(?:[^"\\]|\\.)+")\./,
    )?.[1];
    codexHistory = historyFile
      ? await readFile(JSON.parse(historyFile), "utf8").catch(() => "")
      : latest;
  }
  requests.set(prompt, messages);
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  const send = (delta, finishReason = null) =>
    response.write(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`,
    );
  send({ content: `Reply for ${prompt}` });
  if (prompt === "main task") await finishParent.promise;
  if (prompt === "cancel only this side chat") {
    response.once("close", () =>
      requestCancelled.resolve(!response.writableEnded),
    );
    return;
  }
  if (!response.destroyed) {
    send({}, "stop");
    response.end("data: [DONE]\n\n");
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

let app, page;
const errors = [];
try {
  const plugins =
    process.env.YOMNI_E2E_PLUGINS ?? (await prepareBundledPlugins());
  const launch = async () => {
    app = await electron.launch({
      args: [join(host, "tests/desktop/bootstrap.mjs")],
      cwd: host,
      env: {
        ...process.env,
        YOMNI_TEST_DATA: profile,
        YOMNI_DATA_DIR: profile,
        YOMNI_DEFAULT_CONFIG: configPath,
        YOMNI_PLUGINS_DIR: plugins,
        YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
        ELECTRON_RENDERER_URL: "",
      },
      timeout: 60000,
    });
    page = await workbenchPage(app);
    page.setDefaultTimeout(15000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error")
        console.error("Renderer:", message.text());
    });
    await expect(mainInput()).toBeEditable({ timeout: 15000 });
  };
  const main = () => page.locator(".workbench-chat .workspace:visible");
  const mainInput = () => main().locator(".composer :is(textarea,[contenteditable=true]):visible");
  const tab = (id) => page.locator(`[data-panel-tab-id="side-chat:${id}"]`);
  const chat = (id) => page.locator(`[data-side-conversation="${id}"]`);
  const closeTab = (id) =>
    tab(id)
      .getByRole("button", { name: /Close tab|关闭标签/ })
      .click();
  const sideMenu = () =>
    main().getByRole("button", { name: /^(Side chats|侧边对话)$/ });
  const send = async (input, text) => {
    await input.fill(text);
    await input.press("Enter");
  };
  const call = (
    alias,
    method,
    input,
    positions = ["yomni.app-shell.workspace"],
  ) => nativeContributionCall(page, positions, alias, method, input);
  const conversations = (method, ...args) =>
    call("workflowQuery", method, { args });

  await launch();
  const projectPath = join(artifacts, "workspace");
  await mkdir(projectPath);
  await call("projectOperations", "importDirectory", { path: projectPath, displayName: "Side chat fixture" });
  const model = "side-chat-model";
  const saved = await call("modelOperations", "save", {
    name: "Side chat fixture",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: "test-key",
    models: [model],
    defaultModel: model,
    enabled: true,
  });
  await call("modelOperations", "setDefault", {
    selection: { profileId: saved.id, model, reasoningEffort: "none" },
  });
  await page.evaluate(() => {
    localStorage.setItem("yomni.locale", "en");
    localStorage.setItem("yomni.theme", JSON.stringify({ mode: "light" }));
  });
  await page.reload();
  await send(mainInput(), "main task");
  await expect.poll(() => requests.has("main task")).toBe(true);
  await expect(sideMenu()).toBeVisible();
  const [parent] = await conversations("catalog");

  await send(mainInput(), "/side why this approach");
  await expect.poll(() => requests.has("why this approach")).toBe(true);
  const [first] = await conversations(
    "listSideConversations",
    parent.id,
    parent.projectId,
  );
  await expect(chat(first.id)).toContainText("Reply for why this approach");
  assert.match(JSON.stringify(requests.get("why this approach")), /main task/);
  assert.equal((await conversations("get", parent.id)).run.status, "running");
  await send(chat(first.id).locator("textarea"), "explain more");
  await expect(chat(first.id)).toContainText("Reply for explain more");
  assert.match(
    JSON.stringify(requests.get("explain more")),
    /why this approach/,
  );

  await sideMenu().click();
  await page
    .getByRole("menuitem", { name: /New side chat|新建侧边对话/ })
    .click();
  await expect(page.locator('[data-panel-tab-id^="side-chat:"]')).toHaveCount(
    2,
  );
  const second = (
    await conversations("listSideConversations", parent.id, parent.projectId)
  ).find((item) => item.id !== first.id);
  await send(chat(second.id).locator("textarea"), "cancel only this side chat");
  await expect
    .poll(() => requests.has("cancel only this side chat"))
    .toBe(true);
  await chat(second.id)
    .getByRole("button", { name: /Stop|停止/ })
    .last()
    .click();
  assert.equal(await requestCancelled.promise, true);
  assert.equal((await conversations("get", parent.id)).run.status, "running");
  await tab(first.id).getByText("why this approach", { exact: true }).click();
  await expect(chat(first.id)).toContainText("Reply for explain more");
  await page.screenshot({ path: join(artifacts, "parallel-light.png") });

  finishParent.resolve();
  await expect
    .poll(async () => (await conversations("get", parent.id)).run.status)
    .toBe("completed");
  await closeTab(first.id);
  await expect(tab(first.id)).toHaveCount(0);
  await app.close();
  app = undefined;
  await launch();
  await sideMenu().click();
  await page.getByRole("menuitem", { name: /why this approach/ }).hover();
  await page
    .getByRole("menuitem", { name: /Open side chat|打开侧边对话/ })
    .click();
  await expect(chat(first.id)).toContainText("Reply for explain more");

  await main().locator(".messages")
    .getByText("Reply for main task", { exact: true })
    .evaluate((element) => {
      const selection = document.getSelection();
      const range = document.createRange();
      range.selectNodeContents(element);
      selection.removeAllRanges();
      selection.addRange(range);
    });
  await page.getByRole("button", { name: "Ask in side chat" }).click();
  await expect
    .poll(async () =>
      (
        await conversations(
          "listSideConversations",
          parent.id,
          parent.projectId,
        )
      ).some(
        (item) => item.sideConversation.selectedText === "Reply for main task",
      ),
    )
    .toBe(true);
  const selected = (
    await conversations("listSideConversations", parent.id, parent.projectId)
  ).find(
    (item) => item.sideConversation.selectedText === "Reply for main task",
  );
  await expect(chat(selected.id).locator("blockquote")).toHaveText(
    "Reply for main task",
  );
  await closeTab(selected.id);

  const temporary = await call("workflowWrite", "openSideConversation", {
    args: [parent.id, parent.projectId, { temporary: true }],
  });
  await call("workflowWrite", "update", {
    args: [temporary.id, { title: "Temporary test chat" }],
  });
  await sideMenu().click();
  await page.getByRole("menuitem", { name: "Temporary test chat" }).hover();
  await page.getByRole("menuitem", { name: "Open side chat" }).click();
  await send(chat(temporary.id).locator("textarea"), "temporary question");
  await expect(chat(temporary.id)).toContainText(
    "Reply for temporary question",
  );
  await closeTab(temporary.id);
  await expect(
    page.getByRole("dialog", { name: "Close side chat?" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tab(temporary.id)).toBeVisible();
  await closeTab(temporary.id);
  await page
    .getByRole("dialog", { name: "Close side chat?" })
    .getByRole("button", { name: "Close side chat" })
    .click();
  await expect(tab(temporary.id)).toHaveCount(0);
  assert.equal(await conversations("get", temporary.id), null);

  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await page.evaluate(() =>
    localStorage.setItem("yomni.theme", JSON.stringify({ mode: "dark" })),
  );
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await resizeNativeWorkbench(app, page, 870, 700);
  await sideMenu().click();
  await page.getByRole("menuitem", { name: /why this approach/ }).hover();
  await page
    .getByRole("menuitem", { name: /Open side chat|打开侧边对话/ })
    .click();
  await expect(chat(first.id).locator("textarea")).toBeVisible();
  assert.ok(
    await chat(first.id).evaluate(
      (element) =>
        element.clientWidth >= 320 &&
        element.scrollWidth <= element.clientWidth + 1,
    ),
  );
  await page.screenshot({ path: join(artifacts, "narrow-dark.png") });
  if (process.argv.includes("--codex")) {
    await resizeNativeWorkbench(app, page, 1400, 900);
    await main().locator(".composer .yomni-model-trigger").click();
    const card = page.locator(".yomni-model-selector-card");
    await card.getByRole("button", { name: "Runtime", exact: true }).click();
    await page
      .locator(".yomni-picker-harnesses")
      .getByRole("menuitemradio")
      .filter({ hasText: "Codex" })
      .click();
    await page.keyboard.press("Escape");
    if (await card.isVisible()) await page.keyboard.press("Escape");
    await send(mainInput(), `/side ${codexQuestion}`);
    await expect
      .poll(() => requests.has(codexQuestion), { timeout: 45000 })
      .toBe(true);
    await expect(
      page.locator("[data-side-conversation]:visible"),
    ).toContainText(`Reply for ${codexQuestion}`, { timeout: 45000 });
    assert.match(codexHistory, /main task/);
    await page.screenshot({ path: join(artifacts, "codex-side-chat.png") });
  }
  assert.deepEqual(errors, []);
  console.log(
    "Side chats, independent requests, cancellation, saved history and native narrow layout verified.",
  );
} catch (error) {
  await page
    ?.screenshot({ path: join(artifacts, "failure.png"), timeout: 5000 })
    .catch(() => {});
  throw error;
} finally {
  finishParent.resolve();
  server.closeAllConnections();
  await app?.close().catch(() => {});
  await new Promise((resolve) => server.close(resolve));
}
