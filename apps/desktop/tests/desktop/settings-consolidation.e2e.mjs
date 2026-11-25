import assert from "node:assert/strict";
import { mkdir, readFile, writeFile, appendFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { nativeContributionCall, workbenchPage } from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = join(
  host,
  "artifacts/desktop",
  `settings-consolidation-${Date.now()}`,
);
const profile = join(artifacts, "profile");
await mkdir(profile, { recursive: true });
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
const configFile = join(artifacts, "fixture.yml");
await writeFile(configFile, stringify(config));
const plugins = await prepareBundledPlugins();
const env = {
  ...process.env,
  YOMNI_DATA_DIR: profile,
  YOMNI_TEST_DATA: profile,
  YOMNI_DEFAULT_CONFIG: configFile,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_CONFIG",
  "YOMNI_CONFIG",
  "YOMNI_DEV_BRIDGE_DIR",
])
  delete env[key];
const report = { artifacts, plugins, checks: [], screenshots: [], errors: [] };
let app, page, nativePid;
const call = (alias, method, input = {}) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
async function capture(name) {
  await page.waitForTimeout(450);
  const path = join(artifacts, name + ".png");
  await page.screenshot({ path, animations: "disabled" });
  report.screenshots.push(path);
  const guest = app
    .context()
    .pages()
    .find(
      (candidate) =>
        candidate.url().startsWith("yomni-plugin-ui:") &&
        candidate.url().includes("settings.html"),
    );
  if (guest && name.startsWith("search")) {
    const guestPath = join(artifacts, name + "-content.png");
    await guest.screenshot({ path: guestPath, animations: "disabled" });
    report.screenshots.push(guestPath);
  }
}
async function settings() {
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  await expect(page.locator(".settings-nav")).toBeVisible({ timeout: 30000 });
}
const nav = (name) =>
  page.locator(".settings-nav").getByRole("button", { name, exact: true });
try {
  app = await electron.launch({
    args: [join(host, "tests/desktop/bootstrap.mjs")],
    cwd: host,
    env,
    timeout: 60000,
  });
  nativePid = await app.evaluate(() => process.pid);
  app
    .process()
    .stderr.on(
      "data",
      (data) => void appendFile(join(artifacts, "stderr.log"), data),
    );
  page = await workbenchPage(app);
  page.on("pageerror", (error) => report.errors.push(error.message));
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  await page.evaluate(() => {
    localStorage.setItem("yomni.locale", "zh-CN");
    localStorage.setItem(
      "yomni.settings.navigation.v1",
      JSON.stringify({
        groups: [
          { id: "application", items: ["builtin:general", "builtin:theme"] },
          {
            id: "plugins",
            items: [
              "slot:yomni.network-proxy.settings",
              "slot:yomni.agent-tools.settings",
              "slot:yomni.plugin-manager.settings.providers",
            ],
          },
          { id: "other", items: [] },
          { id: "custom:work", name: "Work", items: ["page:yomni.terminal"] },
        ],
      }),
    );
  });
  await page.reload();
  await page.waitForFunction(() => !!globalThis.yomniPlatform?.services);
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  await page.waitForTimeout(250);
  await settings();
  await expect(page.locator(".settings-nav")).toContainText("个人");
  await expect(nav("网络")).toBeVisible();
  await expect(nav("操作确认")).toHaveCount(0);
  await expect(nav("默认提供者")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "操作确认", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "默认提供者", exact: true }),
  ).toBeVisible();
  const migrated = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("yomni.settings.navigation.v3")),
  );
  assert(
    migrated.groups
      .find((group) => group.id === "application")
      .items.includes("slot:yomni.network-proxy.settings"),
  );
  assert.deepEqual(
    migrated.groups.find((group) => group.id === "custom:work").items,
    ["page:yomni.terminal"],
  );
  report.checks.push(
    "Existing navigation migrates Network into Personal and preserves the custom category; approval/provider panels mount through their declared general slot",
  );
  await capture("general-light");
  await page.getByRole("button", { name: "管理", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await capture("approvals-dialog");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await nav("网络").click();
  await page.getByRole("combobox", { name: "代理模式" }).click();
  await page.getByRole("option", { name: "自定义代理", exact: true }).click();
  await page
    .getByRole("textbox", { name: "代理地址", exact: true })
    .fill("http://127.0.0.1:17890");
  await page
    .getByRole("textbox", { name: "不使用代理的地址", exact: true })
    .fill("*.example.com,localhost");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("已保存并应用");
  assert.equal(
    await call("networkQuery", "resolve", { url: "https://example.org/" }),
    "http://127.0.0.1:17890",
  );
  assert.equal(
    await call("networkQuery", "resolve", { url: "https://www.example.com/" }),
    "",
  );
  report.checks.push(
    "Network saves through the public management service; native Chromium routing applies the proxy and bypass list",
  );
  await capture("network-custom-light");
  await page.getByRole("combobox", { name: "代理模式" }).click();
  await capture("network-mode-menu");
  await page.keyboard.press("Escape");
  await call("networkManagement", "save", { mode: "direct" });
  assert.equal(
    await call("networkQuery", "resolve", { url: "https://example.org/" }),
    "",
  );
  await nav("搜索引擎设置").click();
  let frame;
  await expect
    .poll(
      () => {
        frame = app
          .context()
          .pages()
          .find(
            (candidate) =>
              candidate.url().startsWith("yomni-plugin-ui:") &&
              candidate.url().includes("settings.html"),
          );
        return !!frame;
      },
      { timeout: 30000 },
    )
    .toBe(true);
  frame.on("pageerror", (error) => report.errors.push(error.message));
  await expect(
    frame.getByRole("heading", { name: "搜索引擎设置", exact: true }),
  ).toBeVisible({ timeout: 30000 });
  await expect(
    frame.getByRole("textbox", { name: "代理地址", exact: true }),
  ).toHaveCount(0);
  await expect(
    frame.getByRole("switch", { name: "自定义 HTTP 代理", exact: true }),
  ).toHaveCount(0);
  const engineChoices = frame.getByRole("group", {
    name: "搜索引擎",
    exact: true,
  });
  await expect(engineChoices.getByRole("checkbox")).toHaveCount(8);
  assert.ok(
    await engineChoices.evaluate(
      (element) =>
        getComputedStyle(element).gridTemplateColumns.split(" ").length > 1,
    ),
  );
  for (const name of ["Bing", "Startpage"]) {
    await expect(
      engineChoices.getByRole("checkbox", { name, exact: true }),
    ).toBeChecked();
  }
  await engineChoices
    .getByRole("checkbox", { name: "Google", exact: true })
    .press("Space");
  await expect(
    engineChoices.getByRole("checkbox", { name: "Google", exact: true }),
  ).toBeChecked();
  await capture("search-light");
  report.checks.push(
    "Search engine settings has no proxy controls and still saves the selected engine",
  );
  await call("appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 760, 780);
  await capture("search-dark-narrow");
  await nav("常规").click();
  await capture("general-dark-narrow");
  await nav("搜索引擎设置").click();
  let reopenedSearch;
  await expect
    .poll(() => {
      reopenedSearch = app
        .context()
        .pages()
        .find(
          (candidate) =>
            candidate.url().startsWith("yomni-plugin-ui:") &&
            candidate.url().includes("settings.html"),
        );
      return !!reopenedSearch;
    })
    .toBe(true);
  await expect(
    reopenedSearch.getByRole("checkbox", { name: "Google", exact: true }),
  ).toBeChecked();
  assert.equal(
    await reopenedSearch.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  await nav("网络").click();
  await capture("network-dark-narrow");
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > innerWidth,
  );
  assert.equal(overflow, false);
  await nav("常规").click();
  await page
    .getByRole("combobox", { name: "settings.language" })
    .count()
    .catch(() => 0);
  await page
    .locator(".yomni-settings-page")
    .getByRole("combobox")
    .nth(1)
    .click();
  await page.getByRole("option", { name: "English", exact: true }).click();
  // Locale changes rebuild the declared application frontend; reopen after it is ready.
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 30000,
  });
  await page.waitForTimeout(250);
  await settings();
  await expect(page.locator(".settings-nav")).toContainText("Personal");
  await expect(nav("Network")).toBeVisible();
  await expect(nav("Search engine settings")).toBeVisible();
  await capture("general-english-dark");
  report.checks.push(
    "Light/dark themes, narrow native viewport, English labels, menu Escape and approval dialog checked",
  );
  assert.deepEqual(report.errors, []);
  report.passed = true;
  console.log(JSON.stringify(report, null, 2));
  if (process.env.YOMNI_REVIEW_HOLD === "1") {
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setTitle("Yomni settings review"),
    );
    await new Promise((done) => setTimeout(done, 45000));
  }
} catch (error) {
  report.failure = String(error.stack || error);
  if (page) await capture("failure").catch(() => {});
  throw error;
} finally {
  await writeFile(
    join(artifacts, "report.json"),
    JSON.stringify(report, null, 2),
  );
  if (app) {
    const child = app.process();
    await Promise.race([
      app
        .evaluate(({ app }) => {
          setTimeout(() => app.exit(0), 100);
        })
        .catch(() => {}),
      new Promise((done) => setTimeout(done, 1000)),
    ]);
    // Windows may launch Electron through a wrapper process. Reap the captured
    // native fixture PID too, so a shutdown error dialog cannot outlive this test.
    await new Promise((done) => setTimeout(done, 1000));
    if (nativePid) {
      try {
        process.kill(nativePid);
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    }
    if (child.exitCode === null) child.kill();
  }
}
