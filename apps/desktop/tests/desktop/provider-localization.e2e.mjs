import assert from "node:assert/strict";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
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
  `provider-localization-${Date.now()}`,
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
const titles = {
  zh: ["打开文件", "提取附件文字", "转写音频附件", "打开网页"],
  en: [
    "Open files",
    "Extract attachment text",
    "Transcribe audio attachments",
    "Open web pages",
  ],
};
let app, page, nativePid;
async function openSettings() {
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  await expect(page.locator(".settings-nav")).toBeVisible({ timeout: 30000 });
}
async function capture(name) {
  await page.waitForTimeout(450);
  const path = join(artifacts, `${name}.png`);
  await page.screenshot({ path, animations: "disabled" });
  report.screenshots.push(path);
}
async function checkLanguage(language) {
  const region = page.getByRole("region", {
    name: language === "zh" ? "默认提供者" : "Default providers",
    exact: true,
  });
  for (const title of titles[language]) {
    await expect(
      region.getByRole("combobox", { name: title, exact: true }),
    ).toBeVisible();
    await expect(
      region.locator(".yomni-form-item-copy strong").filter({ hasText: title }),
    ).toBeVisible();
  }
  for (const title of titles[language === "zh" ? "en" : "zh"])
    await expect(region).not.toContainText(title);
  const overflow = await region.evaluate(
    (element) => element.scrollWidth > element.clientWidth + 1,
  );
  assert.equal(overflow, false);
  report.checks.push(
    `${language}: capability labels, accessible names, language isolation and width`,
  );
  return region;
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
  await checkLanguage("zh");
  await capture("chinese-light");

  const chinese = await checkLanguage("zh");
  await chinese
    .getByRole("combobox", { name: titles.zh[1], exact: true })
    .focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("option", { name: "未设置（多个时询问）", exact: true }),
  ).toBeVisible();
  await capture("chinese-dropdown");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  report.checks.push(
    "Chinese provider dropdown opens with Enter and closes with Escape",
  );

  await nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    "appearance",
    "setMode",
    { mode: "dark" },
  );
  await resizeNativeWorkbench(app, page, 800, 740);
  await checkLanguage("zh");
  await capture("chinese-dark-narrow");

  await page
    .getByRole("region", { name: "界面与语言", exact: true })
    .getByRole("combobox")
    .nth(1)
    .click();
  await page.getByRole("option", { name: "English", exact: true }).click();
  await openSettings();
  const english = await checkLanguage("en");
  await capture("english-dark-narrow");
  await english
    .getByRole("combobox", { name: titles.en[2], exact: true })
    .click();
  await expect(
    page.getByRole("option", {
      name: "Not set (ask when multiple)",
      exact: true,
    }),
  ).toBeVisible();
  await capture("english-dropdown-dark-narrow");
  await page.keyboard.press("Escape");

  await page
    .getByRole("region", { name: "Interface and language", exact: true })
    .getByRole("combobox")
    .nth(1)
    .click();
  await page.getByRole("option", { name: "简体中文", exact: true }).click();
  await openSettings();
  await checkLanguage("zh");
  await capture("chinese-restored-dark-narrow");
  report.checks.push(
    "Live Chinese → English → Chinese switching updates every capability label",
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
    await app
      .evaluate(({ app }) => {
        setTimeout(() => app.exit(0), 100);
      })
      .catch(() => {});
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
