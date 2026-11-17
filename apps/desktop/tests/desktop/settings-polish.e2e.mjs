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
let app, page, nativePid;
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
    .locator(".window-titlebar")
    .getByRole("button", { name: /Toggle sidebar|切换侧边栏/ })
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
async function guestPage(locale = "en") {
  let guest;
  await expect
    .poll(
      async () => {
        const candidates = app
          .context()
          .pages()
          .filter(
            (item) =>
              item.url().startsWith("yomni-plugin-ui:") &&
              item.url().includes("settings.html"),
          );
        for (const candidate of candidates.reverse()) {
          if (
            await candidate
              .getByRole("button", {
                name: locale.startsWith("zh") ? "新建智能体" : "New agent",
                exact: true,
              })
              .isVisible()
              .catch(() => false)
          ) {
            guest = candidate;
            return true;
          }
        }
        return false;
      },
      { timeout: 30000 },
    )
    .toBe(true);
  return guest;
}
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
  await prepareAccount(page, auth.credentials);
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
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
    Models: "cpu",
    Plugins: "blocks",
    Connectors: "network",
    Agents: "bot",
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
  assert.equal(icons.Agents, "bot");
  assert.equal(icons["Browser settings"], "compass");
  assert.equal(icons["Desktop pets"], "paw-print");
  assert.equal(icons["Usage statistics"], "bar-chart3");
  assert.equal(icons["Computer Use"], "monitor");
  assert.notEqual(icons["Image generation"], "box");
  report.icons = icons;
  await call("appearance", "setMode", { mode: "light" });
  await capture("settings-icons-light");
  await nav("Appearance").click();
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
  await nav("Agents").click();
  let guest = await guestPage();
  await expect(
    guest.getByRole("button", { name: "New agent", exact: true }),
  ).toBeVisible({ timeout: 30000 });
  await capture("agents-list-english", guest);
  await guest.getByRole("button", { name: "New agent", exact: true }).click();
  await expect(guest.getByLabel("Name", { exact: true })).toBeVisible();
  await guest.getByLabel("Name", { exact: true }).fill("自定义审查员");
  await guest
    .getByRole("textbox", { name: "Instructions", exact: true })
    .fill("保留用户中文指令，并核验代码。");
  await capture("agent-editor-english", guest);
  await guest
    .getByRole("button", { name: "Save changes", exact: true })
    .click();
  await expect(guest.getByRole("status")).toContainText(
    "Saved. Applies to new conversations.",
  );
  await guest
    .getByRole("button", { name: "Copy configuration", exact: true })
    .click();
  await expect(guest.getByLabel("Name", { exact: true })).toHaveValue(
    "自定义审查员 Copy",
  );
  await guest
    .getByRole("button", { name: "Agents and teams", exact: true })
    .click();
  await guest.getByRole("button", { name: "New team", exact: true }).click();
  await guest.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(
    guest.getByRole("dialog", { name: "Keep these changes?" }),
  ).toBeVisible();
  await capture("agent-discard-dialog-english", guest);
  await guest.keyboard.press("Escape");
  await expect(guest.getByRole("dialog")).toHaveCount(0);
  await guest.getByRole("button", { name: "Cancel", exact: true }).click();
  await guest
    .getByRole("button", { name: "Discard changes", exact: true })
    .click();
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
  await nav("智能体").click();
  guest = await guestPage("zh-CN");
  await expect(
    guest.getByRole("button", { name: "新建智能体", exact: true }),
  ).toBeVisible({ timeout: 30000 });
  await capture("agents-list-chinese-dark", guest);
  await guest.getByText("自定义审查员", { exact: true }).click();
  await expect(guest.getByLabel("名称", { exact: true })).toHaveValue(
    "自定义审查员",
  );
  await expect(
    guest.getByRole("textbox", { name: "工作指令", exact: true }),
  ).toHaveValue("保留用户中文指令，并核验代码。");
  await guest.getByRole("button", { name: "复制配置", exact: true }).click();
  await expect(guest.getByLabel("名称", { exact: true })).toHaveValue(
    "自定义审查员 副本",
  );
  await resizeNativeWorkbench(app, page, 800, 780);
  await capture("agent-editor-chinese-dark-narrow", guest);
  assert.equal(
    await guest.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  await guest.getByRole("button", { name: "归档智能体", exact: true }).click();
  await expect(
    guest.getByRole("dialog", { name: "归档智能体？" }),
  ).toBeVisible();
  await capture("agent-archive-dialog-chinese-dark", guest);
  await guest.keyboard.press("Escape");
  await resizeNativeWorkbench(app, page, 1100, 900);
  await nav("常规").click();
  await capture("settings-icons-chinese-dark");
  const connectionsPath = join(artifacts, "connections-icons-chinese-dark.png");
  await page
    .locator('[data-sidebar-group="models"]')
    .screenshot({ path: connectionsPath, animations: "disabled" });
  report.screenshots.push(connectionsPath);
  report.checks.push(
    "Distinct declared setting icons, icon-blue default accent, English and Chinese independent agent lists/editors/dialogs, save, preserved user content, dark/light and narrow views verified.",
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
    if (app.process().exitCode === null) app.process().kill();
  }
  await auth.close();
}
