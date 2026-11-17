import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { workspacePage } from "./account-pages.mjs";
import { enableDefaultAgent } from "./agent-runtime.mjs";

const artifacts = resolve("artifacts/desktop", `startup-loading-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
const data = await mkdtemp(join(artifacts, "profile-"));
const errors = [],
  stderr = [],
  requests = [];
const layouts = [];
async function verifyWorkspaceLayout(page, name) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const main = document
          .querySelector(".yomni-chat-app-main")
          .getBoundingClientRect();
        const home = document
          .querySelector(".workbench-home")
          .getBoundingClientRect();
        return Math.abs(main.bottom - home.bottom);
      }),
    )
    .toBeLessThanOrEqual(2);
  const layout = await page.evaluate(() => {
    const selectors = [
      ".yomni-chat-app-main",
      ".content-slot",
      ".workbench-home",
      ".panel-workspace-layout",
      ".panel-upper",
      ".panel-primary",
      ".panel-region-bottom",
      ".panel-region-right",
    ];
    return {
      viewport: { width: innerWidth, height: innerHeight },
      overflow: document.documentElement.scrollWidth > innerWidth,
      regions: Object.fromEntries(
        selectors.flatMap((selector) => {
          const element = document.querySelector(selector);
          const rect = element?.getBoundingClientRect();
          return rect?.width && rect.height ? [[selector, rect.toJSON()]] : [];
        }),
      ),
    };
  });
  const main = layout.regions[".yomni-chat-app-main"];
  for (const [selector, rect] of Object.entries(layout.regions)) {
    assert(
      rect.bottom <= main.bottom + 2,
      `${name}: ${selector} exceeds workspace`,
    );
    assert(rect.top >= main.top - 2, `${name}: ${selector} exceeds workspace`);
    if (![".panel-primary"].includes(selector))
      assert(
        Math.abs(rect.bottom - main.bottom) <= 2,
        `${name}: ${selector} leaves unused height`,
      );
  }
  assert(!layout.overflow, `${name}: horizontal overflow`);
  layouts.push({ name, ...layout });
}
async function showRightPanel(page) {
  const toggle = page
    .getByRole("button", { name: "Toggle sidebar panel", exact: true })
    .first();
  if ((await toggle.getAttribute("aria-pressed")) !== "true")
    await toggle.click();
  await expect
    .poll(
      async () =>
        (await page.locator(".panel-region-right").boundingBox())?.width ?? 0,
    )
    .toBeGreaterThan(300);
}
const server = createServer(async (request, response) => {
  if (request.method !== "POST")
    return void response
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ data: [] }));
  let raw = "";
  for await (const chunk of request) raw += chunk;
  requests.push(JSON.parse(raw));
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(
    `data: ${JSON.stringify({ choices: [{ delta: { content: "# Deferred ready\n\n**Message rendering works.**\n\n```ts\nconst ready = true;\n```" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const env = {
  ...process.env,
  YOMNI_DATA_DIR: data,
  YOMNI_TEST_DATA: data,
  YOMNI_TEST_CLOSE_DIALOG: "1",
  YOMNI_DEFAULT_CONFIG: resolve("config/default.yml"),
  YOMNI_TRUSTED_CORE_PLUGINS_DIR:
    process.env.YOMNI_PLUGINS_DIR,
  ELECTRON_RENDERER_URL:
    process.env.YOMNI_STARTUP_RENDERER_URL ??
    process.env.YOMNI_STARTUP_RENDERER_URL ??
    "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
const networkByPage = new WeakMap();
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env,
  });
  app.process().stderr?.on("data", (chunk) => stderr.push(String(chunk)));
  app.on("window", (page) => {
    const urls = [];
    networkByPage.set(page, urls);
    void app
      .context()
      .newCDPSession(page)
      .then(async (session) => {
        session.on("Network.requestWillBeSent", (event) =>
          urls.push(event.request.url),
        );
        await session.send("Network.enable");
      })
      .catch((error) => errors.push(error.message));
  });
  await app.context().addInitScript(() => {
    performance.setResourceTimingBufferSize(10000);
    if (!localStorage.getItem("yomni.locale"))
      localStorage.setItem("yomni.locale", "en");
    localStorage.setItem("yomni.settingsPresentation", "modal");
  });
  const account = await app.firstWindow();
  await account.waitForFunction(() => !!window.yomni?.userAccounts);
  await account.evaluate(() =>
    window.yomni.userAccounts.setup({
      username: "startup-loading",
      displayName: "Startup loading",
      password: "startup-loading-123",
    }),
  );
  let page;
  if (
    process.env.YOMNI_STARTUP_RENDERER_URL ??
    process.env.YOMNI_STARTUP_RENDERER_URL
  ) {
    await expect
      .poll(
        () =>
          app
            .windows()
            .some(
              (candidate) =>
                !candidate.isClosed() &&
                candidate
                  .url()
                  .startsWith(
                    process.env.YOMNI_STARTUP_RENDERER_URL ??
                      process.env.YOMNI_STARTUP_RENDERER_URL,
                  ) &&
                !candidate.url().includes("#"),
            ),
        { timeout: 60000 },
      )
      .toBe(true);
    page = app
      .windows()
      .find(
        (candidate) =>
          !candidate.isClosed() &&
          candidate
            .url()
            .startsWith(
              process.env.YOMNI_STARTUP_RENDERER_URL ??
                process.env.YOMNI_STARTUP_RENDERER_URL,
            ) &&
          !candidate.url().includes("#"),
      );
  } else page = await workspacePage(app);
  page.on("pageerror", (error) => errors.push(error.message));
  await expect(page.locator(".workspace")).toBeVisible();
  await enableDefaultAgent(app, page);
  const initial = [...networkByPage.get(page)];
  assert(initial.length > 0, "Missing first-load network recording");
  for (const name of initial)
    assert(
      !/\/(SettingsPage|PluginSettingsPage|ConnectorWorkbench|markdown|file-icon)-[^/]+\.js/.test(
        name,
      ),
      name,
    );
  // A cold workspace must fill its surface before any optional page supplies CSS.
  await verifyWorkspaceLayout(page, "cold-start-before-settings");
  if (
    process.env.YOMNI_STARTUP_RENDERER_URL ??
    process.env.YOMNI_STARTUP_RENDERER_URL
  )
    for (const name of initial)
      assert(
        !/SettingsPage\.tsx|PluginSettingsPage\.tsx|ConnectorWorkbench\.tsx|file-icon-assets|rehype-highlight/.test(
          name,
        ),
        name,
      );
  await page.screenshot({
    path: join(artifacts, "initial-light.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 2560, height: 1700 });
  await page
    .getByRole("button", { name: "Toggle sidebar panel", exact: true })
    .click();
  await expect(page.locator(".panel-region-right")).toBeVisible();
  await page
    .getByRole("button", { name: "Toggle terminal drawer", exact: true })
    .first()
    .click();
  await expect(page.locator(".panel-region-bottom")).toBeVisible();
  await expect(page.locator(".panel-region-bottom .xterm")).toBeVisible({
    timeout: 15000,
  });
  // Opening the first terminal can create a conversation and switch dock scope.
  await showRightPanel(page);
  await page.waitForTimeout(600);
  await verifyWorkspaceLayout(page, "large-window-panels-before-settings");
  await page.screenshot({
    path: join(artifacts, "panels-large-light.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 760, height: 800 });
  await verifyWorkspaceLayout(page, "narrow-window-panels-before-settings");
  await page.screenshot({
    path: join(artifacts, "panels-narrow-light.png"),
    animations: "disabled",
  });
  await page
    .getByRole("button", { name: "Toggle terminal drawer", exact: true })
    .first()
    .click();
  await page.setViewportSize({ width: 1400, height: 900 });
  // These entry points remain usable the first time their code is requested.
  await page.evaluate(() =>
    window.dispatchEvent(new Event("yomni.open-settings")),
  );
  await expect(page.locator(".settings-dialog")).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "Open settings as", exact: true }),
  ).toBeVisible();
  assert(
    networkByPage
      .get(page)
      .some((name) => /SettingsPage.*\.(?:js|tsx)/.test(name)),
  );
  await page.screenshot({
    path: join(artifacts, "settings.png"),
    animations: "disabled",
  });
  await page
    .getByRole("combobox", { name: "Open settings as", exact: true })
    .click();
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.screenshot({
    path: join(artifacts, "settings-menu-light.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).not.toBeVisible();
  await expect(page.locator(".settings-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".settings-dialog")).not.toBeVisible();
  await page.evaluate(() => {
    localStorage.setItem(
      "yomni.theme",
      JSON.stringify({ mode: "dark", lightThemeId: "yomni", darkThemeId: "yomni" }),
    );
  });
  await page.reload();
  await expect(page.locator(".workspace")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset.theme))
    .toBe("dark");
  await page.locator('[data-workbench-id="plugins"]').click();
  await expect(page.locator(".extension-manager")).toBeVisible();
  await page.screenshot({
    path: join(artifacts, "plugin-list-dark.png"),
    animations: "disabled",
  });
  assert(
    networkByPage
      .get(page)
      .some((name) => /PluginSettingsPage.*\.(?:js|tsx)/.test(name)),
  );
  await page.getByText("Filesystem", { exact: true }).first().click();
  await expect(page.locator(".yomni-extension-detail-header")).toBeVisible();
  await page.locator(".yomni-extension-detail-header").scrollIntoViewIfNeeded();
  await page.screenshot({
    path: join(artifacts, "plugin-details.png"),
    animations: "disabled",
  });
  await page.locator('[data-workbench-id="connectors"]').click();
  await expect(page.locator(".connectors-workbench")).toBeVisible();
  assert(
    networkByPage
      .get(page)
      .some((name) => /ConnectorWorkbench.*\.(?:js|tsx)/.test(name)),
  );
  await page.screenshot({
    path: join(artifacts, "connectors.png"),
    animations: "disabled",
  });
  await page.getByRole("tab", { name: /Added/ }).click();
  await page
    .locator(".connector-settings article")
    .filter({ hasText: "Filesystem" })
    .getByRole("button", { name: /Filesystem/ })
    .click();
  await page
    .getByRole("combobox", { name: "Read file or directory", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.screenshot({
    path: join(artifacts, "tool-menu-dark.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).not.toBeVisible();
  await page.locator(".activity-bar").getByRole("button").first().click();
  const address = `http://127.0.0.1:${server.address().port}`;
  const saved = await page.evaluate(async (address) => {
    const profile = await window.yomni.models.saveProfile({
      name: "Deferred fixture",
      protocol: "openai-chat",
      baseUrl: address,
      apiKey: "fixture",
      defaultModel: "fixture",
      models: ["fixture"],
      enabled: true,
    });
    const conversation = await window.yomni.conversations.create("default");
    if (!conversation.ok) throw new Error(conversation.error.message);
    const sessionId = conversation.value.id;
    await new Promise(async (done, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error("Fixture run timed out"));
      }, 30000);
      const off = window.yomni.runs.onEvent((event) => {
        if (
          event.sessionId === sessionId &&
          ["run.completed", "run.failed"].includes(event.type)
        ) {
          clearTimeout(timer);
          off();
          event.type === "run.failed"
            ? reject(new Error(event.message))
            : done();
        }
      });
      const result = await window.yomni.runs.start({
        sessionId,
        projectId: "default",
        content: "Deferred message acceptance",
        selection: {
          profileId: profile.id,
          model: "fixture",
          reasoningEffort: "none",
        },
      });
      if (!result.ok) {
        clearTimeout(timer);
        off();
        reject(new Error(result.error.message));
      }
    });
    const account = (await window.yomni.userAccounts.session()).user.id;
    localStorage.setItem(`yomni:workspace-scope:${account}`, "default");
    localStorage.setItem(
      `yomni:last-conversation:${JSON.stringify([account, "default"])}`,
      sessionId,
    );
    localStorage.setItem(
      "yomni.theme",
      JSON.stringify({ mode: "dark", lightThemeId: "yomni", darkThemeId: "yomni" }),
    );
    return { sessionId };
  }, address);
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset.theme))
    .toBe("dark");
  await expect(
    page.getByRole("heading", { name: "Deferred ready", exact: true }),
  ).toBeVisible({ timeout: 30000 });
  await expect(
    page.getByText("Message rendering works.", { exact: true }),
  ).toBeVisible();
  await verifyWorkspaceLayout(page, "history-dark");
  // Normal messages must have their own geometry without loading a stage UI.
  await expect
    .poll(() =>
      page.locator(".standard-conversation").evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const viewport = element.closest(".yomni-message-scroller-viewport");
        const bounds = viewport.getBoundingClientRect();
        return Math.abs(
          (rect.left + rect.right) / 2 -
            (bounds.left + viewport.clientLeft + viewport.clientWidth / 2),
        );
      }),
    )
    .toBeLessThanOrEqual(2);
  await expect(page.locator(".standard-conversation")).toHaveCSS(
    "display",
    "flex",
  );
  await page.setViewportSize({ width: 2560, height: 1700 });
  await page
    .getByRole("button", { name: "Toggle terminal drawer", exact: true })
    .first()
    .click();
  await expect(page.locator(".panel-region-bottom")).toBeVisible();
  await expect(page.locator(".panel-region-bottom .xterm")).toBeVisible({
    timeout: 15000,
  });
  await showRightPanel(page);
  await page.waitForTimeout(600);
  await verifyWorkspaceLayout(page, "large-window-history-panels-dark");
  await page.screenshot({
    path: join(artifacts, "panels-large-dark.png"),
    animations: "disabled",
  });
  await page
    .getByRole("button", { name: "Toggle terminal drawer", exact: true })
    .first()
    .click();
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.screenshot({
    path: join(artifacts, "message-dark.png"),
    animations: "disabled",
  });
  await page.evaluate(() =>
    window.dispatchEvent(new Event("yomni.open-settings")),
  );
  await expect(page.locator(".settings-nav")).toBeVisible();
  await page.locator(".settings-nav").getByRole("button").nth(3).click();
  await expect(
    page.getByRole("tablist", { name: "Model pages" }),
  ).toBeVisible();
  await page.getByText("Deferred fixture", { exact: true }).first().hover();
  await page.screenshot({
    path: join(artifacts, "settings-models-dark.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 760, height: 800 });
  await page.screenshot({
    path: join(artifacts, "settings-models-narrow-dark.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(page.locator(".settings-dialog")).not.toBeVisible();
  await page.setViewportSize({ width: 760, height: 800 });
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Deferred ready", exact: true }),
  ).toBeVisible();
  await verifyWorkspaceLayout(page, "history-narrow-zh");
  await page.screenshot({
    path: join(artifacts, "message-narrow-zh.png"),
    animations: "disabled",
  });
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  assert.equal(requests.length, 1);
  assert.deepEqual(errors, []);
  await app.close();
  app = undefined;
  assert(
    !stderr.join("").includes("Error occurred in handler"),
    stderr.join(""),
  );
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      { initial, saved, layouts, requests: requests.length, errors, stderr },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ artifacts, requests: requests.length, errors }));
} catch (error) {
  await writeFile(
    join(artifacts, "failure.json"),
    JSON.stringify(
      { error: String(error.stack ?? error), errors, stderr },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await app?.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}
