import { _electron as electron, expect } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import JSZip from "jszip";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { localAuthFixture } from "./local-auth-fixture.mjs";
import {
  workbenchPage,
  prepareAccount,
  nativeContributionCall,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const host = fileURLToPath(new URL("../../", import.meta.url));
const output = join(host, "artifacts/desktop", "diagnostics-" + Date.now());
console.log(output);
const profile = join(output, "profile");
await mkdir(profile, { recursive: true });
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
const plugins = await prepareBundledPlugins();
const auth = await localAuthFixture();
const configFile = join(output, "fixture.yml");
config.profiles.default.plugins["yomni.user-accounts"].config = auth.config;
await writeFile(configFile, stringify(config));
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
  "YOMNI_DEV_BRIDGE_DIR",
])
  delete env[key];
let app, page;
try {
  app = await electron.launch({
    args: [join(host, "tests/desktop/bootstrap.mjs")],
    cwd: host,
    env,
    timeout: 60000,
  });
  app.process().stderr.on("data", (chunk) => {
    const msg = String(chunk);
    if (/diagnostic|storage-usage|activation issues|Error:/.test(msg))
      console.log(msg.slice(0, 650));
  });
  page = await workbenchPage(app);
  page.on("pageerror", (error) => console.error(error.message));
  await prepareAccount(page, auth.credentials);
  const ready = () =>
    expect(page.locator(".composer textarea")).toBeVisible({ timeout: 45000 });
  await ready();
  await page.evaluate(() => {
    localStorage.setItem("yomni.locale", "zh-CN");
    localStorage.setItem("yomni.settingsPresentation", "page");
  });
  await page.reload();
  await ready();
  await resizeNativeWorkbench(app, page, 1160, 800);
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  await expect(page.locator(".desktop-settings-ui").first()).toBeVisible({
    timeout: 20000,
  });
  await page
    .locator(".settings-nav")
    .getByText("日志与诊断", { exact: true })
    .first()
    .click({ timeout: 10000 });
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).first();
  const capture = async (name) => {
    await page.waitForTimeout(450);
    await page.screenshot({ path: join(output, name + ".png") });
  };
  await expect(button("导出 ZIP")).toBeEnabled({ timeout: 10000 });
  await capture("light");
  // Intercept only this test instance's native destinations.
  await app.evaluate(({ clipboard, shell }) => {
    clipboard.writeText = (text) => {
      globalThis.testCopy = text;
    };
    shell.openPath = async (path) => {
      globalThis.testOpened = path;
      return "";
    };
  });
  await button("复制").click();
  await expect
    .poll(() => app.evaluate(() => globalThis.testCopy))
    .toMatch(/^Yomni · /);
  await button("打开目录").click();
  await expect
    .poll(() => app.evaluate(() => globalThis.testOpened))
    .toBe(join(profile, "logs"));
  const toggle = page.getByRole("switch", { name: /详细日志/ }).first();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await page.getByText("最近 24 小时", { exact: true }).first().click();
  await capture("range");
  await page.keyboard.press("Home");
  const option = page.getByRole("option", { name: "最近 1 小时", exact: true });
  await expect(option).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(option).toBeHidden();
  await expect(
    page.getByText("最近 1 小时", { exact: true }).first(),
  ).toBeVisible();
  await nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    "diagnostics",
    "record",
    {
      level: "error",
      operation: "conversation.detail",
      code: "TIMEOUT",
      attempt: 2,
    },
  );
  await page.evaluate(() => console.error("PRIVATE-canary-do-not-log"));
  const path = join(output, "report.zip");
  await app.evaluate(({ dialog }, path) => {
    let cancelled = true;
    dialog.showSaveDialog = async () => {
      if (cancelled) {
        cancelled = false;
        return { canceled: true };
      }
      return { canceled: false, filePath: path };
    };
  }, path);
  await button("导出 ZIP").click();
  await expect(button("导出 ZIP")).toBeEnabled();
  await button("导出 ZIP").click();
  await expect
    .poll(
      async () =>
        readFile(path).then(
          () => true,
          () => false,
        ),
      { timeout: 8000 },
    )
    .toBe(true);
  const zip = await JSZip.loadAsync(await readFile(path));
  const summary = JSON.parse(await zip.file("system.json").async("string"));
  expect(summary.until - summary.since).toBe(3600000);
  expect(summary.count).toBeGreaterThan(0);
  const text = (
    await Promise.all(Object.values(zip.files).map((f) => f.async("string")))
  ).join("\n");
  expect(text).not.toContain("PRIVATE-canary");
  expect(text).toContain("renderer.console");
  expect(text).toContain("conversation.detail");
  console.log("ZIP verified", summary.count);
  await nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    "appearance",
    "setMode",
    { mode: "dark" },
  );
  await resizeNativeWorkbench(app, page, 800, 700);
  await capture("dark-narrow");
  await button("清理日志").click();
  await capture("confirm");
  await page.keyboard.press("Escape");
  await expect(button("取消")).toBeHidden();
  await button("清理日志").click();
  await button("清理").click();
  await expect(button("取消")).toBeHidden();
  await expect(button("清理日志")).toBeDisabled();
  await expect(button("导出 ZIP")).toBeEnabled();
  console.log("PASS diagnostic controls");
} catch (error) {
  console.error(error);
  await page?.screenshot({ path: join(output, "failure.png") }).catch(() => {});
  process.exitCode = 1;
} finally {
  await app?.close();
  await auth.close();
}
