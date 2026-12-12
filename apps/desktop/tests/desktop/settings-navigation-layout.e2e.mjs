import assert from "node:assert/strict";
import { mkdir, readFile, writeFile, appendFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import {
  nativeContributionCall,
  prepareAccount,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";
import { localAuthFixture } from "./local-auth-fixture.mjs";

const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = join(
  host,
  "artifacts/desktop",
  `settings-navigation-${Date.now()}`,
);
const profile = join(artifacts, "profile");
await mkdir(profile, { recursive: true });
const auth = await localAuthFixture();
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].config = auth.config;
config.profiles.default.plugins["yomni.computer-use"].enabled = true;
const configFile = join(artifacts, "fixture.yml");
await writeFile(configFile, stringify(config));
const plugins = await prepareBundledPlugins();
const env = {
  ...process.env,
  YOMNI_TEST_DATA: profile,
  YOMNI_DATA_DIR: profile,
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
let app, page, nativePid, electronProcess;
const group = (id) => page.locator(`[data-sidebar-group="${id}"]`);
const nav = (name) =>
  page.locator(".settings-nav").getByRole("button", { name, exact: true });
const labels = (id) =>
  group(id)
    .locator("[data-sidebar-item]")
    .allTextContents()
    .then((items) => items.map((item) => item.trim()));
const call = (alias, method, input) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
async function open() {
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  await page.waitForTimeout(250);
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  await expect(nav("常规")).toBeVisible({ timeout: 30000 });
}
async function capture(name) {
  await page.waitForTimeout(400);
  const path = join(artifacts, name + ".png");
  await page.screenshot({ path, animations: "disabled" });
  report.screenshots.push(path);
}
async function remove(id, name) {
  await group(id).hover();
  await group(id)
    .getByRole("button", { name: "分类操作: " + name, exact: true })
    .click();
  await page.getByRole("menuitem", { name: "删除分类", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "删除分类", exact: true })
    .click();
  await expect(group(id)).toHaveCount(0);
}
try {
  app = await electron.launch({
    args: [join(host, "tests/desktop/bootstrap.mjs")],
    cwd: host,
    env,
    timeout: 60000,
  });
  electronProcess = app.process();
  nativePid = await app.evaluate(() => process.pid);
  app
    .process()
    .stderr.on(
      "data",
      (data) => void appendFile(join(artifacts, "stderr.log"), data),
    );
  page = await workbenchPage(app);
  page.on("pageerror", (error) => report.errors.push(error.message));
  await prepareAccount(page, auth.credentials);
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  await page.evaluate(() => {
    localStorage.setItem("yomni.locale", "zh-CN");
    localStorage.setItem(
      "yomni.settings.navigation.v2",
      JSON.stringify({
        groups: [
          {
            id: "application",
            items: [
              "builtin:general",
              "builtin:theme",
              "slot:yomni.user-accounts.settings",
              "slot:yomni.storage-usage.settings",
            ],
          },
          { id: "models", name: "模型与连接", items: [] },
          {
            id: "plugins",
            name: "插件与运行",
            items: ["slot:yomni.network-proxy.settings"],
          },
          { id: "other", name: "其他设置", items: [] },
        ],
      }),
    );
  });
  await page.reload();
  await page.waitForFunction(() => !!globalThis.yomniPlatform?.services);
  await open();
  await resizeNativeWorkbench(app, page, 1100, 1020);
  await expect
    .poll(() => labels("application"))
    .toEqual(["常规", "外观", "通知", "网络", "桌面宠物", "存储", "用量统计"]);
  await expect(nav("个人账户")).toHaveCount(0);
  await expect(page.locator(".account-settings")).toBeVisible();
  assert.deepEqual(await labels("models"), [
    "模型",
    "执行引擎",
    "插件",
    "连接器",
    "远程连接",
  ]);
  assert.deepEqual(await labels("plugins"), [
    "浏览器设置",
    "终端设置",
    "智能体",
    "图片生成",
    "电脑操控",
    "系统提示词",
    "Hooks",
  ]);
  await expect(
    group("models").getByText("连接", { exact: true }),
  ).toBeVisible();
  await expect(
    group("plugins").getByText("集成", { exact: true }),
  ).toBeVisible();
  await expect(
    group("other").getByText("插件提供", { exact: true }),
  ).toBeVisible();
  await capture("reference-layout-light");
  report.checks.push(
    "v2 layout migrates to reference grouping and order with renamed navigation labels",
  );
  await nav("网络").click();
  await expect(
    page.getByRole("heading", { name: "网络", exact: true }),
  ).toBeVisible();
  await call("appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 760, 780);
  await capture("network-dark-narrow");
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  await resizeNativeWorkbench(app, page, 1100, 1020);
  await nav("Hooks").click();
  let guest;
  await expect
    .poll(
      () => {
        guest = app
          .context()
          .pages()
          .find(
            (item) =>
              item.url().startsWith("yomni-plugin-ui:") &&
              item.url().includes("settings.html"),
          );
        return !!guest;
      },
      { timeout: 30000 },
    )
    .toBe(true);
  await expect(
    guest.getByRole("heading", { name: "Hooks", exact: true }),
  ).toBeVisible({ timeout: 30000 });
  const hooksPath = join(artifacts, "hooks-dark.png");
  await guest.screenshot({ path: hooksPath });
  report.screenshots.push(hooksPath);
  await nav("常规").click();
  await group("application").hover();
  await group("application")
    .getByRole("button", { name: "分类操作: 个人", exact: true })
    .click();
  await capture("default-category-menu");
  await page.keyboard.press("Escape");
  await remove("application", "个人");
  await expect(nav("常规")).toBeVisible();
  await page.reload();
  await open();
  await expect(group("application")).toHaveCount(0);
  report.checks.push(
    "Default category deletion keeps every settings page and persists after frontend reload",
  );
  const fallbackItems = await group("other")
    .locator("[data-sidebar-item]")
    .evaluateAll((items) => items.map((item) => item.dataset.sidebarItem));
  for (const id of fallbackItems) {
    await page
      .locator(`[data-sidebar-item="${id}"]`)
      .dragTo(group("plugins").getByText("集成", { exact: true }), {
        targetPosition: { x: 40, y: 3 },
      });
    await expect(
      group("plugins").locator(`[data-sidebar-item="${id}"]`),
    ).toHaveCount(1);
  }
  await expect(group("other")).toHaveCount(0);
  await capture("empty-plugin-provided-hidden");
  report.checks.push(
    "Plugin provided hides after its last visible entry moves to another group",
  );
  await page.getByRole("button", { name: "整理设置", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "恢复默认布局", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "恢复默认布局", exact: true })
    .click();
  await expect
    .poll(() => labels("application"))
    .toEqual(["常规", "外观", "通知", "网络", "桌面宠物", "存储", "用量统计"]);
  await capture("reference-layout-dark");
  await page
    .locator(".yomni-settings-page")
    .getByRole("combobox")
    .nth(1)
    .click();
  await page.getByRole("option", { name: "English", exact: true }).click();
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 30000,
  });
  await page.waitForTimeout(250);
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  await expect(nav("Appearance")).toBeVisible({ timeout: 30000 });
  await expect(nav("Network")).toBeVisible();
  await expect(nav("Hooks")).toBeVisible();
  await expect(
    group("models").getByText("Connections", { exact: true }),
  ).toBeVisible();
  await expect(
    group("plugins").getByText("Integrations", { exact: true }),
  ).toBeVisible();
  await capture("reference-layout-english");
  report.checks.push(
    "Light/dark, narrow viewport, menus, Hooks independent page, drag movement, reset and English names verified",
  );
  assert.deepEqual(report.errors, []);
  report.passed = true;
  console.log(JSON.stringify(report, null, 2));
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
    await Promise.race([
      app
        .evaluate(({ app }) => {
          setTimeout(() => app.exit(0), 100);
        })
        .catch(() => {}),
      new Promise((done) => setTimeout(done, 1000)),
    ]);
    await new Promise((done) => setTimeout(done, 1000));
    if (nativePid) {
      try {
        process.kill(nativePid);
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    }
    if (electronProcess?.exitCode === null) electronProcess.kill();
  }
  await auth.close();
}
