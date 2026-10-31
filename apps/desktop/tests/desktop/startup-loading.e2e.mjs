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
  PAL_DATA_DIR: data,
  PAL_TEST_DATA: data,
  PAL_TEST_CLOSE_DIALOG: "1",
  PAL_DEFAULT_CONFIG: resolve("config/default.yml"),
  PAL_TRUSTED_CORE_PLUGINS_DIR: process.env.PAL_PLUGINS_DIR,
  ELECTRON_RENDERER_URL: process.env.PAL_STARTUP_RENDERER_URL ?? "",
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
    if (!localStorage.getItem("pal.locale"))
      localStorage.setItem("pal.locale", "en");
    localStorage.setItem("pal.settingsPresentation", "modal");
  });
  const account = await app.firstWindow();
  await account.waitForFunction(() => !!window.pal?.userAccounts);
  await account.evaluate(() =>
    window.pal.userAccounts.setup({
      username: "startup-loading",
      displayName: "Startup loading",
      password: "startup-loading-123",
    }),
  );
  const page = await workspacePage(app);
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
  if (process.env.PAL_STARTUP_RENDERER_URL)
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
  // These entry points remain usable the first time their code is requested.
  await page.evaluate(() =>
    window.dispatchEvent(new Event("pal.open-settings")),
  );
  await expect(page.locator(".settings-dialog")).toBeVisible();
  assert(
    networkByPage
      .get(page)
      .some((name) => /SettingsPage.*\.(?:js|tsx)/.test(name)),
  );
  await page.screenshot({
    path: join(artifacts, "settings.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(page.locator(".settings-dialog")).not.toBeVisible();
  await page.evaluate(() => {
    localStorage.setItem(
      "pal.theme",
      JSON.stringify({ mode: "dark", lightThemeId: "pal", darkThemeId: "pal" }),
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
  await expect(page.locator(".mu-extension-detail-header")).toBeVisible();
  await page.locator(".mu-extension-detail-header").scrollIntoViewIfNeeded();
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
    const profile = await window.pal.models.saveProfile({
      name: "Deferred fixture",
      protocol: "openai-chat",
      baseUrl: address,
      apiKey: "fixture",
      defaultModel: "fixture",
      models: ["fixture"],
      enabled: true,
    });
    const conversation = await window.pal.conversations.create("default");
    if (!conversation.ok) throw new Error(conversation.error.message);
    const sessionId = conversation.value.id;
    await new Promise(async (done, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error("Fixture run timed out"));
      }, 30000);
      const off = window.pal.runs.onEvent((event) => {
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
      const result = await window.pal.runs.start({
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
    const account = (await window.pal.userAccounts.session()).user.id;
    localStorage.setItem(`pal:workspace-scope:${account}`, "default");
    localStorage.setItem(
      `pal:last-conversation:${JSON.stringify([account, "default"])}`,
      sessionId,
    );
    localStorage.setItem(
      "pal.theme",
      JSON.stringify({ mode: "dark", lightThemeId: "pal", darkThemeId: "pal" }),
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
  await page.screenshot({
    path: join(artifacts, "message-dark.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 760, height: 800 });
  await page.evaluate(() => localStorage.setItem("pal.locale", "zh-CN"));
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Deferred ready", exact: true }),
  ).toBeVisible();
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
      { initial, saved, requests: requests.length, errors, stderr },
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
