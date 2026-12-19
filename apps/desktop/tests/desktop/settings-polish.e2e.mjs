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
  `settings-polish-${Date.now()}`,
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
let app, page, nativePid, child;
const call = (alias, method, input) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
const nav = (name) =>
  page.locator(".settings-nav").getByRole("button", { name, exact: true });
const toggle = () =>
  page
    .locator(".app-sidebar-header-action, .activity-bar-primary button")
    .and(
      page.getByRole("button", {
        name: /^(Collapse sidebar|Expand sidebar|收起侧边栏|展开侧边栏)$/,
      }),
    )
    .click();
const ids = (selector) =>
  page
    .locator(selector + " [data-workbench-id]")
    .evaluateAll((items) => items.map((item) => item.dataset.workbenchId));
async function capture(name, target = page) {
  await target.waitForTimeout(450);
  const path = join(artifacts, name + ".png");
  await target.screenshot({ path, animations: "disabled" });
  report.screenshots.push(path);
}
async function openSettings() {
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  await expect(nav("General")).toBeVisible({ timeout: 30000 });
}
try {
  app = await electron.launch({
    args: [join(host, "tests/desktop/bootstrap.mjs")],
    cwd: host,
    env,
    timeout: 60000,
  });
  nativePid = await app.evaluate(() => process.pid);
  child = app.process();
  child.stderr.on(
    "data",
    (data) => void appendFile(join(artifacts, "stderr.log"), data),
  );
  page = await workbenchPage(app);
  page.on("pageerror", (error) => report.errors.push(error.message));
  await prepareAccount(page, auth.credentials);
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  const disclosure = page.locator(
    ".app-sidebar-workbenches .yomni-navigation-disclosure",
  );
  await expect(disclosure).toHaveAttribute("aria-expanded", "false");
  await disclosure.click();
  await expect(disclosure).toHaveAttribute("aria-expanded", "true");
  await expect(
    page
      .locator('.app-sidebar-workbenches [data-workbench-id*="scheduler"]')
      .first(),
  ).toBeVisible();
  const initialIds = await ids(".app-sidebar-workbenches");
  assert(initialIds.length >= 4, JSON.stringify(initialIds));
  const savedOrder = [...initialIds].reverse();
  await page.evaluate((order) => {
    localStorage.setItem("yomni.locale", "en");
    localStorage.setItem(
      "yomni.sidebar.workbench-entries",
      JSON.stringify(order),
    );
  }, savedOrder);
  await page.reload();
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  await page.waitForTimeout(300);
  await resizeNativeWorkbench(app, page, 1100, 900);
  assert.deepEqual(await ids(".app-sidebar-workbenches"), savedOrder);
  await toggle();
  await expect(page.locator(".activity-bar")).toBeVisible();
  assert.deepEqual(await ids(".activity-bar-primary"), savedOrder);
  await capture("navigation-collapsed-light");
  await toggle();
  for (const id of savedOrder) {
    await page
      .locator(`.app-sidebar-workbenches [data-workbench-id="${id}"]`)
      .click();
    await expect(
      page.locator(`.app-sidebar-workbenches [data-workbench-id="${id}"]`),
    ).toHaveAttribute("aria-current", "page");
    await toggle();
    await expect(
      page.locator(`.activity-bar [data-workbench-id="${id}"]`),
    ).toHaveAttribute("aria-current", "page");
    assert.deepEqual(await ids(".activity-bar-primary"), savedOrder);
    await capture("collapsed-" + id.replaceAll(/[^a-z0-9-]/gi, "-"));
    await page.keyboard.press("Control+b");
    await expect(page.locator(".app-sidebar-workbenches")).toBeVisible();
    await expect(
      page.locator(`.app-sidebar-workbenches [data-workbench-id="${id}"]`),
    ).toHaveAttribute("aria-current", "page");
  }
  report.checks.push(
    "Every contributed and application workbench supports titlebar collapse and Ctrl+B restore without changing the active page; custom interleaved order is retained.",
  );
  await openSettings();
  const icons = {};
  for (const [name, icon] of Object.entries({
    "Models & accounts": "blocks",
    Plugins: "blocks",
    Connectors: "network",
    "Browser settings": "compass",
    "Desktop pets": "paw-print",
    "Usage statistics": "bar-chart3",
    "Image generation": "camera",
    "Computer Use": "monitor",
  })) {
    const entry = nav(name);
    await expect(entry).toBeVisible();
    icons[name] = await entry.locator("svg").getAttribute("data-icon");
    assert.equal(icons[name], icon);
  }
  await expect(nav("Agents")).toHaveCount(0);
  assert.equal(icons["Browser settings"], "compass");
  assert.equal(icons["Desktop pets"], "paw-print");
  assert.equal(icons["Usage statistics"], "bar-chart3");
  assert.equal(icons["Computer Use"], "monitor");
  assert.notEqual(icons["Image generation"], "box");
  report.icons = icons;
  await call("appearance", "setMode", { mode: "light" });
  await capture("settings-icons-light");
  await nav("Appearance & motion").click();
  await capture("appearance-icon-accent");
  assert.equal(
    await page
      .locator(".shell")
      .evaluate((node) =>
        getComputedStyle(node).getPropertyValue("--yomni-accent").trim(),
      )
      .catch(() => ""),
    "#4141fd",
  );
  await call("appearance", "setMode", { mode: "dark" });
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await page.reload();
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  await page.waitForTimeout(300);
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  await expect(nav("电脑操控")).toBeVisible({ timeout: 30000 });
  await expect(nav("智能体")).toHaveCount(0);
  const selectedColor = () =>
    nav("常规").evaluate((node) => getComputedStyle(node).color);
  const darkColor = await selectedColor();
  await resizeNativeWorkbench(app, page, 800, 780);
  const drawer = page.locator(".studio-crumb [aria-label=设置导航]");
  await drawer.click();
  await expect(drawer).toHaveAttribute("aria-expanded", "true");
  await expect(nav("常规")).toBeVisible();
  assert.equal(await selectedColor(), darkColor);
  await capture("settings-icons-chinese-dark");
  const connectionsPath = join(artifacts, "connections-icons-chinese-dark.png");
  await page
    .locator('[data-sidebar-group="models"]')
    .screenshot({ path: connectionsPath, animations: "disabled" });
  report.screenshots.push(connectionsPath);
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveAttribute("aria-expanded", "false");
  report.checks.push(
    "Declared setting icons, icon-blue default accent, English and Chinese navigation without the legacy Agents page, dark/light and narrow views verified.",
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
    if (child?.exitCode === null && child.signalCode === null) child.kill();
  }
  await auth.close();
}
