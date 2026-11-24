import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { parse, stringify } from "yaml";
import { localAuthFixture } from "./local-auth-fixture.mjs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import {
  workbenchPage,
  prepareAccount,
  nativeContributionCall,
} from "./native-services.mjs";

const artifacts = resolve(
  "artifacts/desktop",
  `application-ui-plugins-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
const data = await mkdtemp(join(artifacts, "profile-"));
const errors = [],
  logs = [],
  requests = [];
const server = createServer(async (request, response) => {
  if (request.method === "GET") {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(
      "<!doctype html><title>Plugin browser acceptance</title><h1>PLUGIN_BROWSER_OK</h1>",
    );
    return;
  }
  let raw = "";
  for await (const chunk of request) raw += chunk;
  requests.push(JSON.parse(raw));
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.end(
    `data: ${JSON.stringify({ choices: [{ delta: { content: "PLUGIN_UI_OK\n\n**Connected** through the composer and conversation plugins." }, finish_reason: "stop" }], usage: { prompt_tokens: 8, completion_tokens: 14 } })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const env = {
  ...process.env,
  YOMNI_TEST_DATA: data,
  YOMNI_DATA_DIR: data,
  ELECTRON_RENDERER_URL: "",
  YOMNI_STARTUP_PROFILE: "1",
};
for (const name of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_PLUGINS_DIR",
  "YOMNI_TRUSTED_CORE_PLUGINS_DIR",
])
  delete env[name];
if (process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS) {
  env.YOMNI_PLUGINS_DIR =
    process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS;
  env.YOMNI_TRUSTED_CORE_PLUGINS_DIR =
    process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS;
  env.YOMNI_DEFAULT_CONFIG = resolve("config/default.yml");
}
const localAuth = process.argv.includes("--local-auth")
  ? await localAuthFixture()
  : undefined;
if (localAuth) {
  const config = parse(await readFile(resolve("config/default.yml"), "utf8"));
  config.profiles.default.plugins["yomni.user-accounts"].config =
    localAuth.config;
  env.YOMNI_DEFAULT_CONFIG = join(artifacts, "default.yml");
  await writeFile(env.YOMNI_DEFAULT_CONFIG, stringify(config));
}
let app, page;
const result = { artifacts, data, steps: [], passed: false };
const call = (alias, method, input) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
try {
  const started = performance.now();
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env,
  });
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on("data", (chunk) => {
      logs.push(String(chunk));
      if (String(chunk).includes("[yomni.shutdown]"))
        console.log(String(chunk).trim());
    });
  const observed = new WeakSet();
  const observe = (target) => {
    if (observed.has(target)) return;
    observed.add(target);
    target.on("pageerror", (error) => errors.push(error.message));
    target.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
      if (["warning", "warn", "error"].includes(message.type()))
        logs.push(`[renderer ${message.type()}] ${message.text()}\n`);
    });
  };
  app.on("window", observe);
  for (const target of app.windows()) observe(target);
  page = await workbenchPage(app);
  observe(page);
  await page.waitForFunction(
    () =>
      document.querySelector(".account-login-card") ||
      document.querySelector('#root > span[role="alert"]'),
    { timeout: 30000 },
  );
  if (!(await page.locator(".account-login-card").count()))
    throw new Error("Account view failed to mount");
  await expect(page.locator(".account-login-card")).toBeVisible({
    timeout: 60000,
  });
  result.loginVisibleMs = Math.round(performance.now() - started);
  await page.screenshot({ path: join(artifacts, "01-account.png") });
  expect(await app.evaluate(({ app }) => app.getName())).toBe("Yomni");
  expect(await app.evaluate(({ app }) => app.getPath("userData"))).toBe(
    join(data, "runtime/electron"),
  );
  await prepareAccount(page, localAuth?.credentials);
  await expect(page.locator(".workspace").first()).toBeVisible({
    timeout: 60000,
  });
  const workspaceBounds = await page
    .locator(".workspace")
    .first()
    .boundingBox();
  expect(workspaceBounds.y).toBeLessThan(100);
  const navigationBounds = await page
    .locator(".activity-bar")
    .first()
    .boundingBox();
  expect(navigationBounds.width).toBeLessThan(75);
  const composer = page.locator(".composer textarea").first();
  await expect(composer).toBeEditable({ timeout: 60000 });
  result.workspaceVisibleMs = Math.round(performance.now() - started);
  result.fonts = await page.evaluate(() =>
    ["body", ".composer textarea", ".app-sidebar"].map((selector) => ({
      selector,
      font: getComputedStyle(document.querySelector(selector) ?? document.body)
        .fontFamily,
    })),
  );
  result.steps.push(
    "Account gate, project navigation and composer mounted through public contributions",
  );
  await page.screenshot({ path: join(artifacts, "02-workspace.png") });
  const profile = await call("modelOperations", "save", {
    name: "Local acceptance",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: "fixture-key",
    defaultModel: "fixture",
    models: ["fixture"],
    enabled: true,
  });
  await call("modelOperations", "setDefault", {
    selection: {
      profileId: profile.id,
      model: "fixture",
      reasoningEffort: "none",
    },
  });
  await expect(page.locator(".composer").first()).toContainText("fixture");
  await composer.fill("Check the public plugin connections.");
  await composer.press("Enter");
  await expect(
    page.getByText("PLUGIN_UI_OK", { exact: false }).first(),
  ).toBeVisible({ timeout: 60000 });
  result.steps.push(
    "Composer submission, run output and Markdown conversation rendering",
  );
  await page.screenshot({ path: join(artifacts, "03-conversation.png") });
  await composer.fill("Draft survives settings navigation");
  await page
    .getByRole("button", { name: /^(账户菜单|Account menu)$/ })
    .first()
    .click();
  await page.screenshot({ path: join(artifacts, "04-account-menu.png") });
  await page
    .getByRole("menuitem", { name: /^(设置|Settings)(?:\s|$)/ })
    .first()
    .click();
  await expect(
    page.locator(".yomni-settings-workspace,.settings-dialog").first(),
  ).toBeVisible({ timeout: 30000 });
  result.steps.push("Settings plugin and domain sections mounted");
  await page.screenshot({ path: join(artifacts, "04-settings.png") });
  await page.keyboard.press("Escape");
  await page
    .locator(".activity-bar")
    .getByRole("button", { name: /^(主页|Home)$/ })
    .click();
  await expect(composer).toBeVisible();
  await expect(composer).toHaveValue("Draft survives settings navigation");
  await page.screenshot({ path: join(artifacts, "05-after-settings.png") });
  await page
    .locator(".activity-bar")
    .getByRole("button", { name: /^(插件|Plugins)$/ })
    .click();
  await expect(
    page.locator(".extension-list .yomni-extension-catalog-item").first(),
  ).toBeVisible();
  await page.screenshot({ path: join(artifacts, "06-plugins.png") });
  await page
    .locator(".extension-list .yomni-extension-catalog-item")
    .first()
    .press("Enter");
  await expect(page.locator(".yomni-extension-detail-header")).toBeVisible();
  await page.screenshot({ path: join(artifacts, "07-plugin-details.png") });
  result.steps.push(
    "Plugin manager list and details through its own public service connection",
  );
  await page
    .locator(".activity-bar")
    .getByRole("button", { name: /^(主页|Home)$/ })
    .click();
  await expect(composer).toHaveValue("Draft survives settings navigation");
  for (const mode of ["dark", "light"]) {
    await page
      .getByRole("button", { name: /^(账户菜单|Account menu)$/ })
      .first()
      .click();
    await page.getByRole("menuitem", { name: /^(外观|Appearance)$/ }).focus();
    await page.keyboard.press("ArrowRight");
    await page
      .getByRole("menuitem", { name: /^(明暗模式|Color mode)$/ })
      .focus();
    await page.keyboard.press("ArrowRight");
    await page
      .getByRole("menuitem", {
        name: mode === "dark" ? /^(深色|Dark)$/ : /^(浅色|Light)$/,
      })
      .click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
    await page.screenshot({ path: join(artifacts, `08-${mode}.png`) });
  }
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((window) =>
      window.webContents.getURL().startsWith("yomni-application:"),
    );
    window.setBounds({ width: 1000, height: 760 });
  });
  await expect(composer).toBeVisible();
  await page.screenshot({ path: join(artifacts, "09-narrow.png") });
  result.steps.push(
    "Draft retention, nested account menus, theme switching and narrow window",
  );
  await page.reload();
  await expect(composer).toBeEditable({ timeout: 30000 });
  await expect(composer).toHaveValue("Draft survives settings navigation");
  result.steps.push(
    "Workspace mode, selected conversation and draft restored after window reload",
  );
  await page
    .getByRole("combobox", { name: /^(工作模式|Workspace mode)$/ })
    .first()
    .click();
  await page.getByRole("option", { name: /^(伙伴|Companions)$/ }).click();
  await expect(page.locator(".assistant-plugin-content")).toBeVisible({
    timeout: 30000,
  });
  await page.screenshot({ path: join(artifacts, "09-assistant-mode.png") });
  await page.reload();
  await expect(page.locator(".assistant-plugin-content")).toBeVisible({
    timeout: 30000,
  });
  await page
    .getByRole("combobox", { name: /^(工作模式|Workspace mode)$/ })
    .first()
    .click();
  await page.getByRole("option", { name: /^(项目|Projects)$/ }).click();
  await expect(composer).toBeEditable({ timeout: 30000 });
  await expect(composer).toHaveValue("Draft survives settings navigation");
  result.steps.push(
    "Projects and assistant modes reconnect and preserve the selected mode on reload",
  );
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((window) =>
      window.webContents.getURL().startsWith("yomni-application:"),
    );
    window.setBounds({ width: 1400, height: 900 });
  });
  await page
    .getByRole("button", { name: /^(切换侧栏|Toggle sidebar panel)$/ })
    .click();
  await page
    .getByRole("button", { name: /^(浏览器|Browser)(?:\s+\d+)?$/ })
    .first()
    .click();
  const address = page.locator(".browser-address-input input").first();
  await expect(address).toBeVisible();
  await address.fill(
    `http://127.0.0.1:${server.address().port}/browser-acceptance`,
  );
  await address.press("Enter");
  await expect
    .poll(() =>
      app
        .windows()
        .some((target) => target.url().includes("/browser-acceptance")),
    )
    .toBe(true);
  await page
    .getByRole("button", { name: /^(切换底栏|Toggle terminal drawer)$/ })
    .click();
  await expect(page.locator(".terminal-shell .xterm-screen")).toBeVisible({
    timeout: 30000,
  });
  await expect(address).toBeVisible();
  const terminalProof = join(data, "terminal-proof.txt");
  await page
    .locator(".xterm-helper-textarea")
    .pressSequentially(
      `echo PLUGIN_TERMINAL_OK > '${terminalProof.replaceAll("'", "''")}'`,
      { delay: 20 },
    );
  await page.locator(".xterm-helper-textarea").press("Enter");
  await expect
    .poll(
      async () => {
        const bytes = await readFile(terminalProof).catch(() =>
          Buffer.alloc(0),
        );
        return ["utf8", "utf16le"].some((encoding) =>
          bytes.toString(encoding).includes("PLUGIN_TERMINAL_OK"),
        );
      },
      { timeout: 30000 },
    )
    .toBe(true);
  await page.screenshot({
    path: join(artifacts, "10-browser-and-terminal.png"),
  });
  result.steps.push(
    "Browser navigation and terminal command execution mounted together through public panel contributions",
  );
  result.requests = requests.length;
  result.errors = errors;
  expect(requests.length).toBeGreaterThan(0);
  expect(errors).toEqual([]);
  const quitStarted = performance.now();
  const closed = app.waitForEvent("close");
  void call("application", "quit").catch((error) =>
    logs.push(
      `Shutdown call completed with closed transport: ${error.message}\n`,
    ),
  );
  await closed;
  result.closeMs = Math.round(performance.now() - quitStarted);
  result.steps.push(
    "Application quit through the conversation plugin's public application service",
  );
  app = undefined;
  result.passed = true;
} catch (error) {
  result.failure = String(error?.stack ?? error);
  if (page && !page.isClosed()) {
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
    await writeFile(
      join(artifacts, "failure.html"),
      await page.content(),
    ).catch(() => {});
  }
  throw error;
} finally {
  result.errors = errors;
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  await writeFile(join(artifacts, "runtime.log"), logs.join(""));
  if (result.passed) await app?.close().catch(() => {});
  else await app?.evaluate(({ app }) => app.exit(1)).catch(() => {});
  await new Promise((done) => server.close(done));
  await localAuth?.close();
  console.log(JSON.stringify(result, null, 2));
}
