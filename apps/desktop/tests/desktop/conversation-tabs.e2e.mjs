import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, dirname, join, resolve } from "node:path";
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
const artifacts = join(
  process.env.YOMNI_E2E_ARTIFACTS ?? join(host, "artifacts/desktop"),
  `conversation-tabs-${Date.now()}`,
);
const profile = join(artifacts, "profile");
const configPath = join(artifacts, "config.yml");
await mkdir(profile, { recursive: true });
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
await writeFile(configPath, stringify(config));
const codexFixture = join(artifacts, "codex.cjs");
const codexSource =
  'if (process.argv.includes("--version")) { console.log("codex-cli fixture"); process.exit(0); }\n' +
  'const modelIndex = process.argv.indexOf("--model");\n' +
  'if (modelIndex !== -1 && !process.argv.includes("app-server")) {\n' +
  '  console.log("native-terminal-model=" + process.argv[modelIndex + 1]);\n' +
  '  process.exit(0);\n' +
  '}\n' +
  (await readFile(
    join(host, "../../plugins/model-cli/tests/fixtures/mock-codex.cjs"),
    "utf8",
  ));
await writeFile(codexFixture, codexSource);
if (process.platform === "win32") {
  await writeFile(
    join(artifacts, "codex.cmd"),
    '@node "%~dp0\\codex.cjs" %*\r\n',
  );
} else {
  await writeFile(
    join(artifacts, "codex"),
    '#!/bin/sh\nexec node "$(dirname "$0")/codex.cjs" "$@"\n',
    { mode: 0o755 },
  );
}
const pathKey =
  Object.keys(process.env).find((key) => /^path$/i.test(key)) ?? "PATH";
const codexHarness = "yomni.model-cli.codex-runtime";
console.log(artifacts);

const finishReply = Promise.withResolvers();
const requestedModels = [];
const server = createServer(async (request, response) => {
  if (request.url === "/panel-fixture") {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(
      '<title>Panel transfer fixture</title><input aria-label="Unsubmitted text">',
    );
    return;
  }
  if (request.url === "/favicon.ico") {
    response.writeHead(204).end();
    return;
  }
  if (request.url === "/v1/models") {
    response.setHeader("Content-Type", "application/json");
    response.end(
      JSON.stringify({ data: [{ id: "tab-test" }, { id: "tab-review" }] }),
    );
    return;
  }
  if (request.url !== "/v1/chat/completions") {
    response.writeHead(404).end();
    return;
  }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  requestedModels.push(JSON.parse(Buffer.concat(chunks).toString()).model);
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.write(
    'data: {"choices":[{"index":0,"delta":{"content":"Reply in its own tab"}}]}\n\n',
  );
  await finishReply.promise;
  response.end(
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

let app, page;
try {
  const plugins =
    process.env.YOMNI_E2E_PLUGINS ?? (await prepareBundledPlugins());
  app = await electron.launch({
    args: [join(host, "tests/desktop/bootstrap.mjs")],
    cwd: host,
    env: {
      ...process.env,
      [pathKey]: [artifacts, process.env[pathKey]].filter(Boolean).join(delimiter),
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
  page.on("pageerror", (error) => console.error("Renderer:", error.message));
  page.on("console", (message) => {
    if (["warning", "error"].includes(message.type()))
      console.error("Renderer:", message.text());
  });
  const call = (alias, method, input = {}) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  const write = (method, ...args) => call("workflowWrite", method, { args });
  const tabStrip = page.locator(".conversation-tabs");
  const tabs = tabStrip.getByRole("tab");
  const activeTab = tabStrip.getByRole("tab", { selected: true });
  const draft = page.locator(".workbench-chat > .workspace .composer textarea");
  const add = tabStrip.getByRole("button", { name: "Add tab", exact: true });
  const launcher = page.getByRole("dialog", { name: "Add tab", exact: true });
  const launcherSearch = launcher.getByRole("combobox");
  const openLauncher = async () => {
    await add.click();
    await expect(launcherSearch).toBeFocused();
  };
  const makeDraft = async () => {
    await openLauncher();
    await launcher
      .getByRole("button", { name: "New conversation", exact: true })
      .click();
  };
  const overflow = tabStrip.getByRole("button", {
    name: "Search conversation tabs",
  });
  const screenshot = async (name) => {
    await page.waitForTimeout(450);
    await page.screenshot({ path: join(artifacts, `${name}.png`) });
  };
  await expect(draft).toBeEditable();
  const model = await call("modelOperations", "save", {
    name: "Local tab fixture",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: "test-key",
    models: ["tab-test", "tab-review"],
    defaultModel: "tab-test",
    modelConfigurations: {
      "tab-test": { disabledCompatibilityHarnesses: [codexHarness] },
      "tab-review": {
        disabledCompatibilityHarnesses: [codexHarness],
        reasoningEfforts: ["low", "high"],
        defaultReasoningEffort: "low",
      },
    },
    enabled: true,
  });
  await call("modelOperations", "setDefault", {
    selection: {
      profileId: model.id,
      model: "tab-test",
      reasoningEffort: "none",
    },
  });
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await page.evaluate(() => {
    localStorage.setItem("yomni.locale", "en");
    localStorage.setItem("yomni.theme", JSON.stringify({ mode: "dark" }));
  });
  await page.reload();
  await resizeNativeWorkbench(app, page, 1840, 920);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(tabs).toHaveCount(1);
  await draft.fill("Unsent text in the first tab");
  await openLauncher();
  await launcher.getByRole("button", { name: "Browser", exact: true }).click();
  await expect(
    page.locator(".panel-main-content .browser-panel"),
  ).toBeVisible();
  await tabStrip
    .getByRole("button", { name: "Close panel tab", exact: true })
    .click();
  await expect(draft).toHaveValue("Unsent text in the first tab");
  await openLauncher();
  await launcherSearch.press("Escape");
  await expect(launcher).toBeHidden();
  await expect(add).toBeFocused();
  await openLauncher();
  await launcher
    .getByRole("button", { name: "New conversation", exact: true })
    .click();
  await expect(tabs).toHaveCount(2);
  await expect(draft).toHaveValue("");
  await draft.fill("Send from the second tab");
  await tabs.first().click();
  await expect(draft).toHaveValue("Unsent text in the first tab");
  await tabs.first().press("ArrowRight");
  await expect(tabs.nth(1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(draft).toHaveValue("Send from the second tab");
  await draft.press("Enter");
  await expect(
    page.getByText("Reply in its own tab", { exact: true }),
  ).toBeVisible();
  await expect(activeTab).toHaveText("Send from the second tab");
  await tabs.first().click();
  await expect(draft).toHaveValue("Unsent text in the first tab");
  finishReply.resolve();
  await tabs.nth(1).click();
  await expect(
    page.getByText("Reply in its own tab", { exact: true }),
  ).toBeVisible();
  console.log("Separate drafts and background stream passed");

  const projectPath = join(artifacts, "project");
  await mkdir(projectPath);
  const fixtureFile = join(projectPath, "draft.txt");
  await writeFile(fixtureFile, "Original file");
  await call("projectOperations", "importDirectory", {
    path: projectPath,
    displayName: "Tab fixture project",
  });
  const project = (await call("projects", "list")).items.find(
    ({ path }) => path === projectPath,
  );
  const conversation = await write("create", project.id);
  await write("update", conversation.id, { title: "Review the workspace" });
  await write("appendUiMessage", conversation.id, project.id, {
    id: crypto.randomUUID(),
    role: "assistant",
    content: "This conversation belongs to the fixture project.",
    createdAt: new Date().toISOString(),
  });
  const navItem = page
    .locator(`.app-sidebar [data-sidebar-session="${conversation.id}"]`)
    .filter({ visible: true })
    .last();
  await navItem.click();
  await expect(activeTab).toHaveText("Review the workspace");
  await expect(
    tabStrip.getByRole("tab", { name: "Review the workspace" }),
  ).toHaveCount(1);
  await navItem.click();
  await expect(
    tabStrip.getByRole("tab", { name: "Review the workspace" }),
  ).toHaveCount(1);
  await tabStrip.getByRole("tab", { name: "Send from the second tab" }).click();
  await expect(activeTab).toHaveText("Send from the second tab");
  await tabs.first().click();
  await expect(draft).toHaveValue("Unsent text in the first tab");
  await tabStrip.getByRole("tab", { name: "Review the workspace" }).click();
  await expect(activeTab).toHaveText("Review the workspace");
  await tabStrip
    .locator("[data-panel-tab-id]")
    .filter({ has: page.getByRole("tab", { selected: true }) })
    .getByRole("button", { name: "Close conversation tab" })
    .click();
  await expect(
    tabStrip.getByRole("tab", { name: "Review the workspace" }),
  ).toHaveCount(0);
  await expect(navItem).toBeVisible();
  await openLauncher();
  await launcherSearch.fill("Review the workspace");
  await launcher
    .getByRole("group", { name: "Conversation history" })
    .getByRole("option", { name: "Review the workspace", exact: true })
    .click();
  await expect(activeTab).toHaveText("Review the workspace");
  const right = page.locator(".panel-region-right");
  await page
    .getByRole("button", { name: "Toggle sidebar panel", exact: true })
    .click();
  await right.getByRole("button", { name: /^Browser(?:\s+\d+)?$/ }).click();
  await expect(right.locator(".browser-panel")).toBeVisible();
  await screenshot("conversation-tabs-dark");
  console.log(
    "Sidebar deduplication, cross-project navigation and closing passed",
  );

  const browserUrl = `http://127.0.0.1:${server.address().port}/panel-fixture`;
  const address = right.getByPlaceholder("Enter a URL or search");
  await address.fill(browserUrl);
  await address.press("Enter");
  const browserGuest = (expression) =>
    app.evaluate(
      ({ webContents }, { browserUrl, expression }) => {
        const view = webContents
          .getAllWebContents()
          .find((item) => item.getURL() === browserUrl);
        return expression ? view?.executeJavaScript(expression) : view?.id;
      },
      { browserUrl, expression },
    );
  await expect.poll(() => browserGuest()).toBeTruthy();
  const guestId = await browserGuest();
  await expect.poll(() => browserGuest("document.readyState")).toBe("complete");
  await openLauncher();
  await screenshot("tab-launcher-dark-with-browser");
  await launcherSearch.fill("Send from the second tab");
  await launcher
    .getByRole("group", { name: "Open tabs" })
    .getByRole("option", { name: "Send from the second tab", exact: true })
    .click();
  await expect(activeTab).toHaveText("Send from the second tab");
  await tabStrip.getByRole("tab", { name: "Review the workspace" }).click();
  await expect(right.locator(".browser-panel")).toBeVisible();
  await browserGuest(
    'document.querySelector("input").value = "Unsubmitted browser text"',
  );
  const rightTab = () => right.locator(".panel-tab").first();
  const mainPanel = page.locator(".panel-main-content");
  const lift = async () => {
    await rightTab().dragTo(tabStrip);
    await expect(mainPanel).toBeVisible();
    await expect(right.locator(".panel-tab")).toHaveCount(0);
  };
  const panelTab = () =>
    tabStrip
      .locator(".panel-tab")
      .filter({
        has: page.getByRole("button", { name: "Close panel tab", exact: true }),
      })
      .first();
  const switchConversation = async () => {
    await tabStrip
      .getByRole("tab", { name: "Send from the second tab" })
      .click();
    await expect(activeTab).toHaveText("Send from the second tab");
    await panelTab().getByRole("tab").click();
    await expect(mainPanel).toBeVisible();
  };
  const returnToOrigin = async () => {
    const dockHeader = right.locator(".yomni-panel-dock-header").first();
    const dropTarget =
      (await right.getAttribute("data-hidden")) !== "true"
        ? dockHeader
        : page.getByRole("button", {
            name: "Toggle sidebar panel",
            exact: true,
          });
    await panelTab().dragTo(dropTarget);
    await expect(activeTab).toHaveText("Review the workspace");
    await expect(rightTab()).toBeVisible();
    await expect(panelTab()).toHaveCount(0);
  };
  const closeRightPanel = async () => {
    await rightTab()
      .getByRole("button", { name: "Close tab", exact: true })
      .click();
    await expect(right.locator(".panel-tab")).toHaveCount(0);
  };

  await lift();
  await expect(mainPanel.locator(".browser-panel")).toBeVisible();
  await page.mouse.move(70, 39);
  await screenshot("browser-in-main-tabs");
  await switchConversation();
  await expect(mainPanel.locator(".browser-panel")).toBeVisible();
  await expect.poll(() => browserGuest()).toBe(guestId);
  await expect
    .poll(() => browserGuest('document.querySelector("input").value'))
    .toBe("Unsubmitted browser text");
  await returnToOrigin();
  await expect(right.locator(".browser-panel")).toBeVisible();
  await expect.poll(() => browserGuest()).toBe(guestId);
  await lift();
  await resizeNativeWorkbench(app, page, 900, 720);
  await expect(mainPanel.locator(".browser-panel")).toBeVisible();
  await screenshot("browser-in-main-tabs-narrow");
  await resizeNativeWorkbench(app, page, 1840, 920);
  await page
    .getByRole("button", { name: "Return panel to its conversation" })
    .press("Enter");
  await expect(right.locator(".browser-panel")).toBeVisible();
  await expect.poll(() => browserGuest()).toBe(guestId);
  await closeRightPanel();
  console.log(
    "Native browser page, page state and guest ID survived the round trip",
  );

  await right
    .getByRole("button", { name: /^File Manager(?:\s+\d+)?$/ })
    .click();
  const files = page.locator(".file-manager-root");
  await expect(files).toBeVisible();
  await files.getByRole("treeitem", { name: "draft.txt", exact: true }).click();
  const editor = files
    .locator(".file-pane:not([inert]) .editor-host")
    .getByRole("textbox");
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(" with unsaved edits");
  await lift();
  await switchConversation();
  await expect(mainPanel.locator(".file-manager-root")).toBeVisible();
  await expect(mainPanel.locator(".editor-host")).toContainText(
    "Original file with unsaved edits",
  );
  await returnToOrigin();
  await expect(right.locator(".editor-host")).toContainText(
    "Original file with unsaved edits",
  );
  await expect.poll(() => readFile(fixtureFile, "utf8")).toBe("Original file");
  await closeRightPanel();
  console.log("File editor kept its unsaved contents and its original file");

  await right.getByRole("button", { name: /^Terminal(?:\s+\d+)?$/ }).click();
  const terminal = page.locator(".xterm").filter({ visible: true });
  const terminalCommand = async (command, output) => {
    const input = terminal.locator("textarea");
    await terminal.locator(".xterm-screen").click();
    await expect(input).toBeFocused();
    await page.keyboard.insertText(command);
    await input.press("Enter");
    await expect
      .poll(
        async () =>
          (await terminal.locator(".xterm-rows > div").allTextContents()).map(
            (line) => line.trim(),
          ),
        { timeout: 20000 },
      )
      .toContain(output);
  };
  await terminalCommand(
    `$PanelTransferState = 'same-terminal'; if ((Get-Location).Path -eq '${projectPath.replaceAll("'", "''")}') { 'origin-directory-ok' }`,
    "origin-directory-ok",
  );
  await lift();
  await switchConversation();
  await terminalCommand("Write-Output $PanelTransferState", "same-terminal");
  await returnToOrigin();
  await terminalCommand(
    "Write-Output ('restored:' + $PanelTransferState)",
    "restored:same-terminal",
  );
  await closeRightPanel();
  console.log("Terminal kept its working directory and live shell state");

  await openLauncher();
  await launcherSearch.fill("draft.txt");
  await launcher
    .getByRole("group", { name: "Project files" })
    .getByRole("option", { name: "draft.txt", exact: true })
    .click();
  await expect(mainPanel.locator(".editor-host")).toContainText(
    "Original file",
  );
  await panelTab().getByRole("button", { name: "Close panel tab" }).click();
  await openLauncher();
  await launcherSearch.fill(browserUrl);
  await expect(
    launcher.getByRole("option", { name: /Open URL in browser/ }),
  ).toBeVisible();
  await launcherSearch.press("Enter");
  await expect(mainPanel.locator(".browser-panel")).toBeVisible();
  await expect.poll(() => browserGuest("document.readyState")).toBe("complete");
  await openLauncher();
  await launcherSearch.press("Escape");
  await expect(launcher).toBeHidden();
  await panelTab().getByRole("button", { name: "Close panel tab" }).click();
  await openLauncher();
  await launcher.getByRole("button", { name: "Terminal", exact: true }).click();
  await expect(mainPanel.locator(".xterm")).toBeVisible();
  await panelTab().getByRole("button", { name: "Close panel tab" }).click();
  console.log(
    "Add tab launcher opened search results, URL and terminal in the main area",
  );

  const moved = tabStrip.locator(".panel-tab").filter({
    has: page.getByRole("tab", { name: "Review the workspace", exact: true }),
  });
  await moved.dragTo(tabStrip.locator(".panel-tab").first(), {
    targetPosition: { x: 6, y: 14 },
  });
  await expect(tabs.first()).toHaveText("Review the workspace");
  await moved.getByRole("tab").press("Alt+ArrowRight");
  await expect(tabs.nth(1)).toHaveText("Review the workspace");

  await resizeNativeWorkbench(app, page, 900, 720);
  for (let index = 0; index < 5; index += 1) {
    const before = await tabs.count();
    await makeDraft();
    await expect(tabs).toHaveCount(before + 1);
  }
  await overflow.click();
  const tabList = page.getByRole("dialog", {
    name: "Search conversation tabs",
  });
  const tabSearch = tabList.getByRole("textbox", {
    name: "Search conversation tabs",
  });
  await expect(tabList).toBeVisible();
  await screenshot("conversation-tabs-overflow");
  await tabSearch.press("Escape");
  await expect(tabList).toBeHidden();
  await overflow.click();
  await tabSearch.fill("Review the workspace");
  await expect(tabList.locator("[data-tab-choice]")).toHaveCount(1);
  await tabSearch.press("Enter");
  await expect(activeTab).toHaveText("Review the workspace");
  await nativeServiceCall(page, "appearance", "setMode", { mode: "light" });
  await page.evaluate(() =>
    localStorage.setItem("yomni.theme", JSON.stringify({ mode: "light" })),
  );
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(tabs).toHaveCount(1);
  await add.click();
  await expect(launcherSearch).toBeVisible();
  await screenshot("tab-launcher-light-narrow");
  const reviewer = "代码审查员";
  const configurationPanel = launcher.locator(".tab-launcher-configuration");
  await expect(
    launcher.getByRole("option", { name: reviewer, exact: true }),
  ).toHaveCount(0);
  await expect(
    launcher.getByRole("button", { name: "Choose a role", exact: true }),
  ).toHaveCount(0);
  await launcherSearch.fill(reviewer);
  await expect(
    launcher.getByRole("option", { name: reviewer, exact: true }),
  ).toHaveCount(0);
  await launcherSearch.press("Escape");
  await expect(launcher).toBeHidden();
  await makeDraft();
  await expect(tabs).toHaveCount(2);
  const composerRole = page.getByRole("button", {
    name: "Choose an assistant or team",
  });
  await composerRole.click();
  await page.getByText(reviewer, { exact: true }).click();
  await expect(composerRole).toContainText(reviewer);
  await screenshot("conversation-tabs-light");
  console.log("Narrow-window overflow, Escape, and light theme passed");

  const composerModel = page.locator(
    ".workbench-chat .composer .yomni-model-trigger",
  );
  const configure = (name) =>
    launcher.getByRole("button", {
      name: `Launch options for ${name}`,
      exact: true,
    });
  const launchConfigured = configurationPanel.getByRole("button", {
    name: "Open chat",
    exact: true,
  });
  const savedModels = () =>
    page.evaluate(() =>
      Object.keys(localStorage)
        .filter((key) => key.startsWith("yomni.conversation.model.v1:"))
        .map((key) => JSON.parse(localStorage.getItem(key))),
    );
  const codex = launcher.getByRole("option", { name: /^Codex\s+Chat$/ });
  const modelSearch = configurationPanel.getByRole("textbox", {
    name: "Search Codex models",
  });

  await call("connectionOperations", "saveLaunchPreferences", {
    defaultSurface: "chat",
    defaultAgentId: null,
    approvalMode: "own",
    overrides: {
      codex: {
        executable: process.execPath,
        args: ["-e", "console.log('codex-terminal-fixture')"],
      },
    },
    customAgents: [],
  });
  await expect(launcher).toBeHidden();
  await add.click();
  await expect(
    launcher.getByRole("option", { name: /^Codex\s+Connect for chat$/ }),
  ).toBeVisible();
  await configure("Codex").click();
  await expect(
    configurationPanel.getByRole("button", { name: "Connect Codex" }),
  ).toBeVisible();
  await expect(
    configurationPanel.getByRole("button", { name: "Open terminal" }),
  ).toBeVisible();
  await screenshot("tab-launcher-connect-codex");
  await page.keyboard.press("Escape");
  await expect(configurationPanel).toBeHidden();
  await launcherSearch.press("Escape");
  await expect(launcher).toBeHidden();

  const direct = await call("modelOperations", "save", {
    name: "Local Codex Direct fixture",
    protocol: "openai-responses",
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: "codex-direct-test-key",
    models: ["direct-tab-test", "direct-tab-review"],
    defaultModel: "direct-tab-test",
    enabled: true,
  });
  await page.reload();
  const composerPicker = page.locator(".yomni-model-selector-card");
  await composerModel.click();
  await composerPicker.locator('[data-model-id$="/direct-tab-review"]').click();
  await composerPicker
    .getByRole("button", { name: "Runtime", exact: true })
    .click();
  const composerRuntimes = page.locator(".yomni-picker-harnesses");
  const directRuntime = composerRuntimes
    .getByRole("menuitemradio")
    .filter({ hasText: "Codex" });
  await expect(directRuntime).toContainText("Direct");
  await directRuntime.click();
  await expect(composerRuntimes).toBeHidden();
  await composerModel.click();
  await expect(composerPicker).toBeHidden();
  await expect(composerModel).toContainText("direct-tab-review");
  await add.click();
  await expect(codex).toBeVisible();
  await codex.click();
  await expect(launcher).toBeHidden();
  await expect(tabs).toHaveCount(2);
  await expect(composerModel).toContainText("direct-tab-review");
  await add.click();
  await configure("Codex").click();
  await expect(modelSearch).toBeVisible();
  await expect(
    configurationPanel.getByRole("button", { name: "Connect Codex" }),
  ).toHaveCount(0);
  await modelSearch.fill("direct-tab-test");
  await configurationPanel.locator('[data-model-id$="/direct-tab-test"]').click();
  await expect(
    configurationPanel.getByRole("button", { name: "Open terminal", exact: true }),
  ).toBeEnabled();
  await screenshot("tab-launcher-codex-direct");
  await launchConfigured.click();
  await expect(tabs).toHaveCount(3);
  await expect(composerModel).toContainText("direct-tab-test");
  expect(await savedModels()).toEqual(
    expect.arrayContaining(
      ["direct-tab-test", "direct-tab-review"].map((model) =>
        expect.objectContaining({
          profileId: direct.id,
          model,
          harness: codexHarness,
        }),
      ),
    ),
  );
  await draft.fill("Send with Codex Direct from the tab launcher");
  await draft.press("Enter");
  await expect(page.getByText("native answer", { exact: true })).toBeVisible();
  const codexCalls = (await readFile(join(artifacts, "codex.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((entry) => JSON.parse(entry));
  expect(codexCalls).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "spawn",
        isolated: true,
        apiKeyPresent: false,
      }),
      expect.objectContaining({
        method: "thread/start",
        params: expect.objectContaining({ model: "direct-tab-test" }),
      }),
      expect.objectContaining({ method: "turn/start" }),
    ]),
  );
  console.log("Codex Direct opens and sends without a native CLI connection");
  await call("modelOperations", "save", {
    id: direct.id,
    name: direct.name,
    protocol: "openai-responses",
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    models: ["direct-tab-test", "direct-tab-review"],
    defaultModel: "direct-tab-test",
    enabled: false,
  });
  await call("modelOperations", "setDefault", {
    selection: { profileId: model.id, model: "tab-test", reasoningEffort: "none" },
  });

  await call("connectionOperations", "save", {
    name: "Local Codex fixture",
    adapterId: "codex",
    executable: codexFixture,
    authentication: "cli",
    models: ["fixture", "fixture-review", "fixture-fast"],
    enabled: true,
  });
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await page.evaluate(() =>
    localStorage.setItem("yomni.theme", JSON.stringify({ mode: "dark" })),
  );
  await page.reload();
  await resizeNativeWorkbench(app, page, 1440, 840);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(tabs).toHaveCount(1);
  await add.click();
  await expect(launcherSearch).toBeVisible();
  const pi = launcher.getByRole("option", { name: /^Pi\s+Chat$/ });
  const yomni = launcher.getByRole("option", { name: /^Yomni\s+Chat$/ });
  await expect(yomni).toHaveCount(1);
  await expect(codex).toHaveCount(1);
  await expect(pi).toHaveCount(1);
  await expect(configure("Pi")).toBeVisible();
  const codexArrow = configure("Codex");
  const codexRow = codex.locator("..");
  const transparent = "rgba(0, 0, 0, 0)";
  await codex.hover();
  await expect(codexRow).not.toHaveCSS("background-color", transparent);
  const rowBackground = await codexRow.evaluate(
    (row) => getComputedStyle(row).backgroundColor,
  );
  await codexArrow.hover();
  await expect(codexRow).toHaveCSS("background-color", rowBackground);
  await expect(codex).toHaveCSS("background-color", transparent);
  await expect(codexArrow).toHaveCSS("background-color", transparent);
  const rowBody = await codex.boundingBox();
  const rowArrow = await codexArrow.boundingBox();
  expect(Math.abs(rowBody.x + rowBody.width - rowArrow.x)).toBeLessThan(1);
  await screenshot("tab-launcher-primary-dark");
  const closeCurrentChatTab = async () => {
    await tabStrip
      .locator("[data-panel-tab-id]")
      .filter({ has: page.getByRole("tab", { selected: true }) })
      .getByRole("button", { name: "Close conversation tab" })
      .click();
    await expect(tabs).toHaveCount(1);
  };
  await yomni.click();
  await expect(tabs).toHaveCount(2);
  await expect(composerModel).toContainText("tab-test");
  await closeCurrentChatTab();
  await add.click();
  await configure("Pi").click();
  await configurationPanel.locator('[data-model-id$="/tab-review"]').click();
  await screenshot("tab-launcher-pi");
  await launchConfigured.click();
  await expect(tabs).toHaveCount(2);
  await expect(composerModel).toContainText("tab-review");
  expect(await savedModels()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ model: "tab-review", harness: "yomni.pi-agent.runtime" }),
    ]),
  );
  await draft.fill("Send with Pi Direct from the tab launcher");
  await draft.press("Enter");
  await expect(
    page.getByText("Reply in its own tab", { exact: true }),
  ).toBeVisible({ timeout: 30_000 });
  expect(requestedModels).toContain("tab-review");
  await closeCurrentChatTab();
  await add.click();
  await configure("Pi").click();
  await expect(
    configurationPanel.getByRole("button", { name: "Open terminal", exact: true }),
  ).toBeEnabled();
  await page.keyboard.press("Escape");
  await launcherSearch.press("Escape");
  await expect(launcher).toBeHidden();
  await add.click();
  await codex.click();
  await expect(tabs).toHaveCount(2);
  await expect(composerModel).toContainText(/fixture/i);
  await expect(launcher).toBeHidden();
  await add.click();
  await configure("Codex").click();
  await expect(launcher).toHaveAttribute(
    "data-configuration-side",
    /left|right/,
  );
  await expect(configure("Codex")).toHaveAttribute("aria-expanded", "true");
  await expect(codex).toBeVisible();
  await expect(configurationPanel.locator(".yomni-picker-runtime")).toHaveCount(
    0,
  );
  await expect(modelSearch).toBeVisible();
  await modelSearch.fill("fixture-review");
  await expect(configurationPanel.locator(".picker-model")).toHaveCount(1);
  await modelSearch.press("Escape");
  await expect(modelSearch).toHaveValue("");
  await expect(configurationPanel.locator(".picker-model")).toHaveCount(3);
  await expect(configurationPanel.getByRole("slider")).toHaveCount(0);
  const fast = configurationPanel.getByRole("button", { name: "Fast mode" });
  await expect(fast).toHaveAttribute("aria-pressed", "false");
  await fast.press("Space");
  await expect(fast).toHaveAttribute("aria-pressed", "true");
  const efforts = configurationPanel.getByRole("radiogroup", {
    name: "Reasoning effort",
  });
  await expect(efforts.getByRole("radio", { name: "Follow CLI" })).toHaveCount(0);
  await expect(efforts.getByRole("radio", { checked: true })).toHaveCount(0);
  const low = efforts.getByRole("radio", { name: "Low", exact: true });
  await low.press("Space");
  await expect(low).toBeChecked();
  await low.press("ArrowRight");
  await expect(
    efforts.getByRole("radio", { name: "High", exact: true }),
  ).toBeChecked();
  await screenshot("tab-launcher-model-dark");
  await configurationPanel.screenshot({
    path: join(artifacts, "tab-launcher-config-closeup.png"),
  });
  await launchConfigured.click();
  await expect(tabs).toHaveCount(3);
  await expect(composerModel).toContainText(/fixture/i);
  expect(await savedModels()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        model: "fixture",
        cliReasoning: "high",
        fastMode: true,
      }),
    ]),
  );
  await expect(launcher).toBeHidden();
  await add.click();
  await configure("Codex").click();
  await configurationPanel.locator('[data-model-id$="/fixture-review"]').click();
  await configurationPanel
    .getByRole("button", { name: "Open terminal", exact: true })
    .click();
  await expect(page.locator(".panel-main-content .xterm-rows")).toContainText(
    "native-terminal-model=fixture-review",
  );
  await tabStrip
    .getByRole("button", { name: "Close panel tab", exact: true })
    .click();

  await nativeServiceCall(page, "appearance", "setMode", { mode: "light" });
  await page.evaluate(() => {
    localStorage.setItem("yomni.locale", "zh-CN");
    localStorage.setItem("yomni.theme", JSON.stringify({ mode: "light" }));
  });
  await page.reload();
  await resizeNativeWorkbench(app, page, 1200, 800);
  await tabStrip
    .getByRole("button", { name: "添加标签页", exact: true })
    .click();
  await expect(
    page.getByRole("option", { name: /^Codex\s+聊天$/ }),
  ).toBeVisible();
  await expect(page.getByRole("option", { name: /^Pi\s+聊天$/ })).toBeVisible();
  await expect(page.getByRole("option", { name: /^Yomni\s+聊天$/ })).toBeVisible();
  await screenshot("tab-launcher-primary-zh");
  await page
    .getByRole("button", { name: "Codex 启动选项", exact: true })
    .hover();
  await page
    .getByRole("dialog", { name: "添加标签页", exact: true })
    .screenshot({
      path: join(artifacts, "tab-launcher-unified-row-zh.png"),
    });
  await page
    .getByRole("button", { name: "Codex 启动选项", exact: true })
    .click();
  await expect(
    page.getByRole("textbox", { name: "搜索 Codex 模型", exact: true }),
  ).toBeVisible();
  await screenshot("tab-launcher-model-zh");
  console.log(
    "Verified role selection, Yomni and Pi Direct chat, and model-aware terminal actions",
  );
} catch (error) {
  await page
    ?.screenshot({ path: join(artifacts, "failure.png") })
    .catch(() => {});
  throw error;
} finally {
  finishReply.resolve();
  await app?.close().catch(() => {});
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
