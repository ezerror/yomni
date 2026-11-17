import { _electron as electron, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { appendFileSync } from "node:fs";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";

const artifacts = resolve("artifacts/desktop", `plugin-platform-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
const data = join(artifacts, "profile");
await mkdir(data, { recursive: true });
const source = process.argv.includes("--source");
const root = source
  ? resolve("../../plugins")
  : await prepareBundledPlugins(undefined, join(artifacts, "bundled"));
const env = {
  ...process.env,
  YOMNI_TEST_DATA: data,
  YOMNI_DATA_DIR: data,
  YOMNI_PLUGINS_DIR: root,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: root,
  YOMNI_DEFAULT_CONFIG: resolve("config/default.yml"),
  YOMNI_STARTUP_PROFILE: "1",
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.ELECTRON_RENDERER_URL;
const started = Date.now(),
  errors = [],
  consoleErrors = [],
  consoleWarnings = [],
  failedResources = [],
  stderr = [],
  screenshots = [];
let app, page, mainPid;
const snapshot = async (name) => {
  const path = join(artifacts, name + ".png");
  const png = await app.evaluate(async ({ BrowserWindow, desktopCapturer }) => {
    const window = BrowserWindow.getAllWindows().find(
      (candidate) =>
        candidate.webContents.getURL().startsWith("yomni-application:") &&
        candidate.webContents.getURL().endsWith("/index.html"),
    );
    if (!window) throw new Error("Acceptance window unavailable");
    const sourceId = window.getMediaSourceId();
    const [width, height] = window.getSize();
    const sources = await desktopCapturer.getSources({
      types: ["window"],
      thumbnailSize: { width, height },
    });
    const source = sources.find((candidate) => candidate.id === sourceId);
    if (!source || source.thumbnail.isEmpty())
      throw new Error("Acceptance window capture unavailable");
    return source.thumbnail.toPNG().toString("base64");
  });
  await writeFile(path, Buffer.from(png, "base64"));
  screenshots.push(path);
};
const watched = new WeakSet();
const watch = (target) => {
  if (watched.has(target)) return;
  watched.add(target);
  target.on("pageerror", (error) =>
    errors.push(`${target.url()}: ${error.message}`),
  );
  target.on("console", (message) => {
    if (message.type() === "warning")
      consoleWarnings.push(`${target.url()}: ${message.text()}`);
    if (message.type() === "error")
      consoleErrors.push(`${target.url()}: ${message.text()}`);
  });
  target.on("response", (response) => {
    if (response.status() >= 400)
      failedResources.push({ url: response.url(), status: response.status() });
  });
  target.on("requestfailed", (request) =>
    failedResources.push({
      url: request.url(),
      error: request.failure()?.errorText,
    }),
  );
};
const step = (name) =>
  appendFileSync(
    join(artifacts, "steps.log"),
    `${new Date().toISOString()} ${name}\n`,
  );
const call = async (alias, method, input = {}) => {
  step(`call ${alias}.${method}`);
  const result = await page.evaluate(
    ({ alias, method, input }) =>
      window.yomniPlatform.services.call(alias, method, input),
    { alias, method, input },
  );
  step(`done ${alias}.${method}`);
  return result;
};
const setPluginEnabled = async (id, enabled) => {
  const preparation = await call("pluginManagement", "prepareEnable", {
    id,
    enabled,
  });
  await call("pluginManagement", "setEnabled", {
    id,
    enabled,
    ...(preparation?.token ? { token: preparation.token } : {}),
  });
};
const settingsPage = async () => {
  await page.getByRole("button", { name: /^(Account menu|账户菜单)$/ }).click();
  await page.getByRole("menuitem", { name: /^(Settings|设置)/ }).click();
  await expect(page.locator(".settings-nav")).toBeVisible();
};
const titles = (descriptor) =>
  new RegExp(
    `^(?:${[
      descriptor.title,
      ...Object.values(descriptor.locales ?? {}).map((value) => value.title),
    ]
      .filter(Boolean)
      .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("|")})$`,
  );
let projectlessCheck, settingsCheck;
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/plugin-platform-bootstrap.mjs")],
    env,
  });
  mainPid = await app.evaluate(() => process.pid);
  app.process().stderr?.on("data", (chunk) => {
    stderr.push(String(chunk));
    appendFileSync(join(artifacts, "native.log"), chunk);
  });
  app
    .process()
    .stdout?.on("data", (chunk) =>
      appendFileSync(join(artifacts, "native.log"), chunk),
    );
  app.context().on("page", watch);
  app.context().pages().forEach(watch);
  page = await app.firstWindow({ timeout: 60000 });
  watch(page);
  await expect(page).toHaveURL(/^yomni-application:\/\//, { timeout: 45000 });
  await page.locator('input[name="username"]').waitFor({ timeout: 45000 });
  const loginReadyMs = Date.now() - started;
  await snapshot("01-initial-account");
  await page.locator('input[name="username"]').fill("platform-test");
  await page.locator('input[name="displayName"]').fill("Platform Test");
  await page.locator('input[name="password"]').fill("platform-test-12345");
  await page.locator('input[name="confirmation"]').fill("platform-test-12345");
  await page.locator('button[type="submit"]').click();
  await expect(page.locator(".account-login")).toHaveCount(0, {
    timeout: 30000,
  });
  await expect(page.locator(".application-layout")).toBeVisible({
    timeout: 30000,
  });
  await page.waitForTimeout(350);
  await expect(page.locator("body")).not.toContainText(
    "Service task limit reached",
  );
  const catalog = await page.evaluate(() =>
    window.yomniPlatform.services.call("pluginCatalog", "list", {}),
  );
  assert.deepEqual(catalog.errors, []);
  assert.deepEqual(
    catalog.plugins
      .filter(
        (plugin) => plugin.enabled && (plugin.error || plugin.issues.length),
      )
      .map((plugin) => ({
        id: plugin.manifest.id,
        error: plugin.error,
        issues: plugin.issues,
      })),
    [],
  );
  for (const id of [
    "yomni.app-shell",
    "yomni.user-accounts",
    "yomni.conversations",
    "yomni.conversation-workflow",
    "yomni.app-conversations",
    "yomni.runs",
    "yomni.agent-tools",
  ])
    assert.equal(
      catalog.plugins.find((plugin) => plugin.manifest.id === id)?.state,
      "active",
      id,
    );
  await writeFile(
    join(artifacts, "plugins.json"),
    JSON.stringify(catalog, null, 2),
  );
  await snapshot("02-workbench");
  const workbenchReadyMs = Date.now() - started;
  assert.equal(
    await page.evaluate(() => "yomni" in window),
    false,
    "The application frontend must use ordinary services and native presentation ports",
  );

  // Projects is an optional product feature, never the lifetime root of a chat.
  let projectlessFailure;
  await setPluginEnabled("yomni.app-projects", false);
  try {
    await expect
      .poll(
        async () =>
          (await call("pluginCatalog", "list")).plugins.find(
            (plugin) => plugin.manifest.id === "yomni.app-projects",
          )?.enabled,
      )
      .toBe(false);
    await expect(page.locator(".application-layout")).toBeVisible();
    step("open independent draft");
    await page.locator(".app-sidebar-new:not([data-workbench-id])").click();
    const conversation = await call("workflowWrite", "create", {
      args: [undefined],
    });
    assert.equal(conversation.projectId, undefined);
    await call("workflowWrite", "update", {
      args: [conversation.id, { title: "Independent acceptance" }],
    });
    await call("workflowWrite", "appendUiMessage", {
      args: [
        conversation.id,
        undefined,
        {
          id: crypto.randomUUID(),
          role: "assistant",
          content: "Local conversation check; no model request.",
          createdAt: new Date().toISOString(),
        },
      ],
    });
    step("open persisted independent conversation");
    await page.locator(`[data-sidebar-session="${conversation.id}"]`).click();
    await writeFile(
      join(artifacts, "projectless-data.json"),
      JSON.stringify(
        {
          stored: await call("workflowQuery", "get", {
            args: [conversation.id],
          }),
          warnings: consoleWarnings,
        },
        null,
        2,
      ),
    );
    await expect(
      page.getByText("Local conversation check; no model request.", {
        exact: true,
      }),
    ).toBeVisible({ timeout: 20000 });
    const runs = await call("runsQuery", "list", { args: [] });
    assert.equal(
      runs.length,
      0,
      "This UI acceptance must not start paid model inference",
    );
    projectlessCheck = {
      sessionId: conversation.id,
      projectOwnerDisabled: true,
      modelRequests: 0,
    };
    await snapshot("03-projectless-conversation");
  } catch (error) {
    projectlessFailure = error;
    await writeFile(
      join(artifacts, "projectless-failure.txt"),
      String(error.stack ?? error),
    );
    throw error;
  } finally {
    try {
      await setPluginEnabled("yomni.app-projects", true);
    } catch (error) {
      await writeFile(
        join(artifacts, "project-restore-failure.txt"),
        String(error.stack ?? error),
      );
      if (projectlessFailure)
        throw new AggregateError(
          [projectlessFailure, error],
          "Projectless workflow and restoration both failed; see their evidence files",
        );
      throw error;
    }
  }

  // Listing metadata must not mount every optional plugin's settings frontend.
  await settingsPage();
  await page.waitForTimeout(850);
  await expect(page.locator(".plugin-settings-layer")).toHaveCount(0);
  await snapshot("04-settings-general");
  const pages = await call("pluginCatalog", "settings");
  const preferred = [
    "yomni.prompt-manager",
    "yomni.hooks",
    "yomni.websearch",
    "yomni.pets",
    "yomni.imagegen",
  ];
  const nativePages = pages
    .filter((item) => item.enabled && item.renderMode !== "host-injection")
    .sort((a, b) => {
      const rank = (id) =>
        preferred.includes(id) ? preferred.indexOf(id) : preferred.length;
      return rank(a.id) - rank(b.id) || a.id.localeCompare(b.id);
    });
  assert(
    nativePages.length >= 2,
    "The default product should offer at least two independent plugin settings pages",
  );
  for (const descriptor of nativePages.slice(0, 2))
    await page
      .locator(".settings-nav")
      .getByRole("button", { name: titles(descriptor) })
      .click();
  await expect(page.locator(".plugin-settings-layer")).toHaveCount(2);
  const frontendPages = () =>
    app
      .context()
      .pages()
      .filter((candidate) => candidate.url().startsWith("yomni-plugin-ui:"));
  await expect
    .poll(() => frontendPages().length, { timeout: 30000 })
    .toBeGreaterThanOrEqual(2);
  for (const frontend of frontendPages())
    await expect(frontend.locator("body")).not.toHaveText("", {
      timeout: 30000,
    });
  settingsCheck = {
    visited: nativePages.slice(0, 2).map((item) => item.id),
    views: frontendPages().map((frontend) => ({ url: frontend.url() })),
  };
  await snapshot("05-two-plugin-settings");
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: titles(nativePages[0]) })
    .click();
  await expect(page.locator(".plugin-settings-layer")).toHaveCount(2);
  await snapshot("06-first-settings-retained");

  await page
    .locator(".settings-nav")
    .getByRole("button", { name: /^(Theme|主题设置)$/ })
    .click();
  for (const mode of ["dark", "light"]) {
    await page.getByRole("combobox", { name: /^(Mode|显示模式)$/ }).click();
    await page
      .getByRole("option", {
        name: mode === "dark" ? /^(Dark|深色)$/ : /^(Light|浅色)$/,
      })
      .click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
    await page.waitForTimeout(350);
    await snapshot(`07-theme-${mode}`);
    await page
      .locator(".settings-nav")
      .getByRole("button", { name: titles(nativePages[0]) })
      .click();
    await page.waitForTimeout(350);
    await snapshot(`07-plugin-${mode}`);
    await page
      .locator(".settings-nav")
      .getByRole("button", { name: /^(Theme|主题设置)$/ })
      .click();
  }

  await page.locator('[data-workbench-id="plugins"]').click();
  await expect(
    page.locator(".extension-list .yomni-extension-catalog-item").first(),
  ).toBeVisible();
  await snapshot("08-plugin-list");
  await page.locator(".extension-add-menu-trigger").getByRole("button").click();
  await expect(page.getByRole("menu")).toBeVisible();
  await snapshot("09-plugin-menu");
  await page.keyboard.press("Escape");
  const search = page.getByRole("textbox", { name: /^(Search|搜索)/ });
  await search.fill("yomni.prompt-manager");
  await expect(
    page.locator(".extension-list .yomni-extension-catalog-item"),
  ).toHaveCount(1);
  await page
    .locator(".extension-list .yomni-extension-catalog-item")
    .locator(".yomni-manage-item-copy")
    .click();
  await expect(page.locator(".yomni-extension-detail-header h1")).toBeVisible();
  await snapshot("10-plugin-detail");
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(
      (window) =>
        window.webContents.getURL().startsWith("yomni-application:") &&
        window.webContents.getURL().endsWith("/index.html"),
    );
    window.setSize(820, 740);
  });
  await page.waitForTimeout(350);
  await snapshot("11-narrow-plugin-detail");
  assert.deepEqual(errors, []);
  assert.deepEqual(failedResources, []);
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      {
        source,
        artifacts,
        url: page.url(),
        loginReadyMs,
        workbenchReadyMs,
        projectlessCheck,
        settingsCheck,
        errors,
        consoleErrors,
        consoleWarnings,
        failedResources,
        screenshots,
        stderr,
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify(
      {
        artifacts,
        loginReadyMs,
        workbenchReadyMs,
        screenshots,
        errors,
        consoleErrors,
        consoleWarnings,
      },
      null,
      2,
    ),
  );
} catch (error) {
  if (page && !page.isClosed()) {
    await snapshot("failure");
    await writeFile(
      join(artifacts, "page.txt"),
      await page.locator("body").innerText(),
    );
  }
  await writeFile(
    join(artifacts, "failure.json"),
    JSON.stringify(
      {
        error: String(error.stack ?? error),
        errors,
        consoleErrors,
        consoleWarnings,
        failedResources,
        stderr,
        url: page?.url(),
      },
      null,
      2,
    ),
  );
  console.error("Native acceptance failed; artifacts:", artifacts);
  throw error;
} finally {
  if (app) {
    const quitStarted = Date.now();
    let timer;
    try {
      await Promise.race([
        (async () => {
          const exited = new Promise((resolve) => {
            if (app.process().exitCode !== null) return resolve();
            app.process().once("exit", resolve);
          });
          if (page && !page.isClosed())
            void page
              .evaluate(() =>
                window.yomniPlatform.services.call("application", "quit", {}),
              )
              .catch(() => {});
          else
            await app.evaluate(({ app }) => {
              setImmediate(() => app.quit());
            });
          await exited;
        })(),
        new Promise((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error("Native application did not exit within 20 seconds"),
              ),
            20000,
          );
        }),
      ]);
      await writeFile(
        join(artifacts, "exit.json"),
        JSON.stringify({ ok: true, ms: Date.now() - quitStarted }),
      );
    } catch (error) {
      await writeFile(
        join(artifacts, "exit.json"),
        JSON.stringify({ ok: false, error: String(error) }),
      );
      if (mainPid) {
        try {
          process.kill(mainPid);
        } catch {}
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}
