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
  `settings-groups-${Date.now()}`,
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
  "YOMNI_DEV_BRIDGE_DIR",
])
  delete env[key];
const report = { artifacts, checks: [], screenshots: [], errors: [] };
let app, page, nativePid;
const nav = (name) =>
  page.locator(".settings-nav").getByRole("button", { name, exact: true });
const call = (alias, method, input) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
async function openSettings() {
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  await expect(page.locator(".settings-nav")).toBeVisible({ timeout: 30000 });
}
async function capture(name, target = page) {
  await target.waitForTimeout(450);
  const path = join(artifacts, `${name}.png`);
  await target.screenshot({ path, animations: "disabled" });
  report.screenshots.push(path);
}
async function assertFits(target = page) {
  const overflow = await target
    .locator(".yomni-settings-panel")
    .evaluateAll((panels) =>
      panels.flatMap((panel) =>
        [
          ...panel.querySelectorAll(
            ".yomni-settings-panel-body, .yomni-form-item-control",
          ),
        ]
          .filter((element) => element.clientWidth > 0)
          .filter((element) => element.scrollWidth > element.clientWidth + 1)
          .map((element) => ({
            className: element.className,
            clientWidth: element.clientWidth,
            scrollWidth: element.scrollWidth,
          })),
      ),
    );
  assert.deepEqual(overflow, []);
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
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await page.reload();
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  await resizeNativeWorkbench(app, page, 1240, 900);
  await openSettings();
  await expect(
    page.getByRole("heading", { name: "默认提供者", exact: true }),
  ).toBeVisible();
  await assertFits();
  const general = page.getByRole("region", { name: "界面与语言", exact: true });
  const providers = page.getByRole("region", {
    name: "默认提供者",
    exact: true,
  });
  await expect(providers.locator(".yomni-form-item-copy small")).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "已允许的提供者委托", exact: true }),
  ).toContainText("没有记住的委托授权");
  await capture("general-light");

  const help = page.getByRole("button", {
    name: "默认提供者",
    exact: true,
  });
  await help.hover();
  await expect(page.getByRole("tooltip")).toContainText("账户默认");
  await capture("group-help-light");
  await page.getByRole("heading", { name: "常规", exact: true }).hover();
  await help.focus();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  const presentation = general.getByRole("combobox").first();
  await presentation.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
  await capture("select-light");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await page.getByRole("button", { name: "管理", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await capture("approvals-dialog-light");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  report.checks.push(
    "General contributions share groups; help replaces repeated descriptions; keyboard dropdown and approval dialog work.",
  );

  await nav("网络").click();
  await expect(page.locator(".yomni-settings-panel").first()).toBeVisible();
  await assertFits();
  await capture("network-light");

  await call("appearance", "setMode", { mode: "dark" });
  await nav("常规").click();
  await capture("general-dark");
  await resizeNativeWorkbench(app, page, 800, 740);
  await assertFits();
  await capture("general-dark-narrow");
  await presentation.click();
  await expect(page.getByRole("listbox")).toBeVisible();
  await capture("select-dark-narrow");
  await page.keyboard.press("Escape");
  await nav("网络").click();
  await assertFits();
  await capture("network-dark-narrow");
  report.checks.push(
    "General and Network fit wide/light and 800px/dark native windows, including the open dropdown.",
  );

  await nav("浏览器设置").click();
  let browserPage;
  await expect
    .poll(
      async () => {
        for (const candidate of [page, ...app.context().pages()]) {
          if (
            await candidate
              .getByRole("heading", { name: "浏览器设置", exact: true })
              .isVisible()
              .catch(() => false)
          ) {
            browserPage = candidate;
            return true;
          }
        }
        return false;
      },
      { timeout: 30000 },
    )
    .toBe(true);
  await assertFits(browserPage);
  await capture("browser-dark-narrow", browserPage);
  report.checks.push(
    "Independently contributed browser settings use the shared group layout and fit the narrow window.",
  );

  await nav("常规").click();
  await general.getByRole("combobox").nth(1).click();
  await page.getByRole("option", { name: "English", exact: true }).click();
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 30000,
  });
  await openSettings();
  await expect(
    page.getByRole("heading", { name: "Default providers", exact: true }),
  ).toBeVisible();
  await assertFits();
  await capture("general-english-dark-narrow");
  const englishProviders = page.getByRole("region", {
    name: "Default providers",
    exact: true,
  });
  report.emptyCapabilityLabels = await englishProviders
    .locator(".yomni-form-item-copy strong")
    .evaluateAll(
      (labels) => labels.filter((label) => !label.textContent.trim()).length,
    );
  await englishProviders.getByRole("combobox").first().click();
  await expect(
    page.getByRole("option", {
      name: "Not set (ask when multiple)",
      exact: true,
    }),
  ).toBeVisible();
  await capture("select-english-dark-narrow");
  await page.keyboard.press("Escape");
  const englishHelp = page.getByRole("button", {
    name: "Default providers",
    exact: true,
  });
  await englishHelp.focus();
  await expect(page.getByRole("tooltip")).toContainText("Account defaults");
  await page.keyboard.press("Escape");
  report.checks.push(
    "English labels and keyboard-accessible group help follow the application locale.",
  );
  assert.deepEqual(report.errors, []);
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
    const child = app.process();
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
    if (child.exitCode === null) child.kill();
  }
}
