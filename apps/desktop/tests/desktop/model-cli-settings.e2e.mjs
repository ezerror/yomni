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
  `model-cli-settings-${Date.now()}`,
);
const profile = join(artifacts, "profile");
const bin = join(artifacts, "bin");
await mkdir(profile, { recursive: true });
await mkdir(bin, { recursive: true });
const fixture = await readFile(
  join(host, "../../plugins/model-cli/tests/fixtures/mock-codex.cjs"),
  "utf8",
);
await writeFile(
  join(bin, "codex.cjs"),
  'if (process.argv.includes("--version")) { console.log("codex-cli fixture"); process.exit(0); }\n' +
    fixture,
);
await writeFile(join(bin, "codex.cmd"), '@"%~dp0\\codex.cjs" %*\r\n');
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
const configFile = join(artifacts, "fixture.yml");
await writeFile(configFile, stringify(config));
const plugins = await prepareBundledPlugins();
const env = {
  ...process.env,
  PATH: `${bin};${process.env.PATH ?? process.env.Path ?? ""}`,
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
// Windows environment names are case insensitive, including in child_process.
for (const key of Object.keys(env))
  if (key !== "PATH" && key.toLowerCase() === "path") delete env[key];
const report = { artifacts, checks: [], screenshots: [], errors: [] };
let app, page, nativePid;
async function capture(name, surface = page) {
  await page.waitForTimeout(500);
  const path = join(artifacts, `${name}.png`);
  await surface.screenshot({ path, animations: "disabled" });
  report.screenshots.push(path);
}
async function openModels(zh) {
  const name = zh ? "模型" : "Models";
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  const compact = page
    .locator(".yomni-settings-compact-navigation")
    .getByRole("combobox");
  const wide = page
    .locator(".settings-nav")
    .getByRole("button", { name, exact: true });
  await expect(compact.or(wide).filter({ visible: true })).toBeVisible();
  if (await compact.isVisible()) {
    await compact.click();
    await page.getByRole("option", { name, exact: true }).click();
  } else {
    await wide.click();
  }
}
async function openEditor(zh, existing = false) {
  const back = page.getByRole("button", {
    name: zh ? "供应商" : "Providers",
    exact: true,
  });
  if (await back.isVisible()) await back.click();
  if (existing) {
    await page
      .locator(".model-connection-list")
      .getByRole("button", { name: /Codex CLI/ })
      .click();
    await page
      .locator(".model-connection-detail")
      .getByRole("button", {
        name: zh ? "连接设置" : "Connection settings",
        exact: true,
      })
      .click();
  } else {
    await page
      .getByRole("button", {
        name: zh ? "新增供应商" : "Add provider",
        exact: true,
      })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "CLI", exact: true })
      .click();
    await page
      .locator(".model-provider-grid")
      .getByRole("button", { name: /Codex/ })
      .click();
  }
  await expect(page.getByRole("dialog")).toBeVisible();
}
async function scan(zh) {
  await page
    .getByRole("button", {
      name: zh ? "检测本机 CLI" : "Detect local CLIs",
      exact: true,
    })
    .click();
  await expect(page.locator(".cli-discovery")).toContainText(
    "codex-cli fixture",
    { timeout: 45000 },
  );
  await expect(
    page.getByRole("textbox", {
      name: zh ? "CLI 程序路径" : "CLI executable path",
      exact: true,
    }),
  ).toHaveValue(join(bin, "codex.cjs"));
}
async function assertFits() {
  assert.equal(
    await page
      .getByRole("dialog")
      .evaluate((el) => el.scrollWidth > el.clientWidth + 1),
    false,
  );
  assert.equal(
    await page
      .locator(".cli-discovery")
      .evaluate((el) => el.scrollWidth > el.clientWidth + 1),
    false,
  );
}
async function openComposerModels() {
  const trigger = page.locator(".composer .yomni-model-trigger");
  if ((await trigger.getAttribute("aria-expanded")) !== "true")
    await trigger.click();
  const menu = page.locator(".yomni-model-selector-card");
  const search = menu.getByRole("textbox");
  await expect(search).toBeVisible();
  return { trigger, menu, search };
}
try {
  app = await electron.launch({
    args: [join(host, "tests/desktop/model-cli-settings-bootstrap.mjs")],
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
  page.setDefaultTimeout(20000);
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
  const workspaceCall = (alias, method, input) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  const apiModel = await workspaceCall("modelOperations", "save", {
    name: "DeepSeek",
    protocol: "openai-chat",
    baseUrl: "http://127.0.0.1:1/v1",
    models: ["deepseek-flash", "fixture"],
    defaultModel: "deepseek-flash",
    enabled: true,
  });
  await workspaceCall("modelOperations", "setDefault", {
    selection: {
      profileId: apiModel.id,
      model: "deepseek-flash",
      reasoningEffort: "none",
    },
  });
  await openModels(true);
  await openEditor(true);
  await scan(true);
  report.checks.push(
    "Real settings contributor discovers and fills the fixture executable through process permission checks",
  );
  await page
    .getByRole("button", { name: "检测连接并获取模型", exact: true })
    .click();
  await expect(page.getByRole("checkbox", { name: /fixture/i })).toBeVisible();
  await capture("chinese-light-connected");
  report.checks.push(
    "CLI account inspection and model discovery run the fixture stdio process",
  );
  await app.evaluate(() => {
    globalThis.cliDiscoveryFault = "throw";
  });
  await page.getByRole("button", { name: "检测本机 CLI", exact: true }).click();
  await expect(page.locator(".cli-discovery [role=alert]")).toContainText(
    "进程执行权限",
  );
  await expect(page.locator(".cli-discovery")).not.toContainText(
    "codex-cli fixture",
  );
  await expect(page.getByRole("dialog")).not.toContainText(
    /Error invoking|Native CLI process|plugins:slot-call/,
  );
  await capture("chinese-light-permission-error");
  await app.evaluate(() => {
    globalThis.cliDiscoveryFault = "result";
  });
  await page.getByRole("button", { name: "检测本机 CLI", exact: true }).click();
  await expect(page.locator(".cli-discovery [role=status]")).toContainText(
    "手动填写路径",
  );
  await expect(page.getByRole("dialog")).not.toContainText(
    /ENOENT|internal|cli.exe/,
  );
  report.checks.push(
    "Thrown IPC errors and returned executable errors stay out of page text; retry clears stale success",
  );
  await app.evaluate(() => {
    globalThis.cliDiscoveryFault = undefined;
  });
  await scan(true);
  await page.getByRole("checkbox", { name: /fixture/i }).check();
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await capture("chinese-light-list");
  await page.reload();
  const { trigger, menu, search } = await openComposerModels();
  await expect(trigger).toContainText("deepseek-flash");
  const engine = menu.getByRole("button", { name: "运行引擎", exact: true });
  await engine.click();
  const pi = page.getByRole("menuitemradio", { name: "Pi", exact: true });
  await expect(
    page.getByRole("menuitemradio", { name: "Yomni", exact: true }),
  ).toBeVisible();
  await expect(pi).toBeVisible();
  await capture("composer-light-api-engines");
  await pi.click();
  await expect(engine).toContainText("Pi");
  report.checks.push(
    "An API connection offers Yomni and Pi and displays the selected runtime",
  );

  const duplicate = menu.locator('button[data-model-id$="/fixture"]');
  const apiFixture = menu.locator(
    `button[data-model-id="${apiModel.id}/fixture"]`,
  );
  const codex = duplicate.filter({ hasText: /Codex CLI/i });
  await expect(duplicate).toHaveCount(2);
  await expect(apiFixture).toContainText("DeepSeek");
  await expect(codex).toHaveCount(1);
  await expect(
    menu.getByRole("button", { name: "快速模式", exact: true }),
  ).toHaveCount(0);
  await capture("composer-light-models");
  await capture("composer-light-picker-detail", menu);
  await codex.click();
  await expect(menu).toBeVisible();
  await expect(codex).toHaveAttribute("aria-pressed", "true");
  await expect(apiFixture).toHaveAttribute("aria-pressed", "false");
  await expect(trigger).toContainText("Fixture", { ignoreCase: true });
  await expect(menu.locator(".yomni-picker-runtime-name")).toHaveText(
    "Codex CLI",
  );
  await expect(engine).toHaveCount(0);
  const reasoning = menu.getByRole("button", { name: "思考强度", exact: true });
  await expect(reasoning).toContainText("跟随 CLI");
  await reasoning.click();
  const slider = menu.getByRole("slider");
  await slider.press("End");
  await expect(slider).toHaveAttribute("aria-valuetext", "高");
  await menu
    .getByRole("button", { name: "恢复默认思考强度", exact: true })
    .click();
  await expect(slider).toHaveAttribute("aria-valuetext", "跟随 CLI");
  await reasoning.click();
  const fast = menu.getByRole("button", { name: "快速模式", exact: true });
  await fast.click();
  await expect(fast).toHaveAttribute("aria-pressed", "true");
  await capture("composer-light-codex-selected");
  await capture("composer-light-codex-detail", menu);
  report.checks.push(
    "Two connections with the same model id remain distinct; native Codex shows its fixed runtime, native reasoning and Fast options",
  );
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await workspaceCall("appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 760, 740);
  await openComposerModels();
  await search.fill("deepseek-flash");
  await search.press("Enter");
  await expect(trigger).toContainText("deepseek-flash");
  await expect(engine).toBeVisible();
  await expect(fast).toHaveCount(0);
  await search.fill("fixture");
  await expect(duplicate).toHaveCount(2);
  await capture("composer-dark-narrow-models");
  await capture("composer-dark-narrow-picker-detail", menu);
  assert.ok(
    await menu.evaluate((el) => {
      const bounds = el.getBoundingClientRect();
      return (
        el.scrollWidth <= el.clientWidth + 1 &&
        bounds.left >= 0 &&
        bounds.right <= window.innerWidth + 1
      );
    }),
    "Model picker fits the narrow window and its contents fit its width",
  );
  await codex.press("Enter");
  await expect(codex).toHaveAttribute("aria-pressed", "true");
  await expect(menu.locator(".yomni-picker-runtime-name")).toHaveText(
    "Codex CLI",
  );
  await expect(trigger).toContainText("Fixture", { ignoreCase: true });
  report.checks.push(
    "The chat composer switches from DeepSeek to a Codex CLI model through the actual slot, then switches back and selects Codex again by keyboard in the narrow dark window",
  );
  await search.fill("not-a-fixture-model");
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await search.press("Escape");
  await expect(menu).toHaveCount(0);
  await openModels(true);
  await openEditor(true, true);
  await scan(true);
  await assertFits();
  await capture("chinese-dark-narrow");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await openEditor(true);
  await page.getByRole("combobox", { name: "认证方式", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
  await capture("chinese-dark-narrow-menu");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  report.checks.push(
    "Saved list/editor, dark narrow window, wrapping and Enter/Escape in the shared selector",
  );
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await page.reload();
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  await openModels(false);
  await openEditor(false, true);
  await app.evaluate(() => {
    globalThis.cliDiscoveryFault = "throw";
  });
  await page
    .getByRole("button", { name: "Detect local CLIs", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".cli-discovery [role=alert]")).toContainText(
    "process permission",
  );
  await expect(page.getByRole("dialog")).not.toContainText(
    /Error invoking|Native CLI process|plugins:slot-call/,
  );
  await assertFits();
  await capture("english-dark-narrow-permission-error");
  await app.evaluate(() => {
    globalThis.cliDiscoveryFault = undefined;
  });
  await scan(false);
  await capture("english-dark-narrow-recovered");
  report.checks.push(
    "English error translation, keyboard discovery and recovery after IPC failure",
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
