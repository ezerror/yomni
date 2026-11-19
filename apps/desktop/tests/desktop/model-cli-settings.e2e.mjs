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
await writeFile(
  join(bin, "models.json"),
  JSON.stringify([
    {
      model: "gpt-6.1-sol",
      displayName: "GPT-6.1-Sol",
      inputModalities: ["text", "image"],
      supportedReasoningEfforts: ["low", "medium", "high"].map(
        (reasoningEffort) => ({ reasoningEffort }),
      ),
      serviceTiers: [{ id: "priority", name: "Fast" }],
    },
    {
      model: "gpt-6.1-terra",
      displayName: "GPT-6.1-Terra",
      inputModalities: ["text", "image"],
      supportedReasoningEfforts: [{ reasoningEffort: "high" }],
    },
    {
      model: "gpt-6-sol",
      displayName: "GPT-6-Sol",
      inputModalities: ["text"],
      supportedReasoningEfforts: [{ reasoningEffort: "low" }],
    },
  ]),
);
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
async function capture(name, target = page) {
  await page.waitForTimeout(500);
  const path = join(artifacts, `${name}.png`);
  await target.screenshot({ path, animations: "disabled" });
  report.screenshots.push(path);
}
async function openModels(zh) {
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: zh ? "模型" : "Models", exact: true })
    .click();
  await page
    .getByRole("tab", { name: zh ? "本地 CLI" : "Local CLI", exact: true })
    .click();
}
async function openEditor(zh, existing = false) {
  if (existing)
    await page
      .locator(".agent-connections-section")
      .getByRole("button", { name: zh ? "编辑" : "Edit", exact: true })
      .first()
      .click();
  else
    await page
      .getByRole("button", { name: zh ? "添加 CLI" : "Add CLI", exact: true })
      .first()
      .click();
  await expect(page.getByRole("dialog")).toBeVisible();
}
async function advancedFields(zh, show) {
  const toggle = page.getByRole("button", {
    name: zh ? "高级设置" : "Advanced settings",
    exact: true,
  });
  if (((await toggle.getAttribute("aria-expanded")) === "true") !== show)
    await toggle.click();
}
async function scan(zh) {
  await advancedFields(zh, true);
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
  const trigger = page
    .locator(".composer")
    .getByRole("button", { name: "模型与思考设置", exact: true });
  await trigger.click();
  const menu = page.getByRole("dialog", { name: "模型与思考设置" });
  await expect(menu.locator(".picker-list")).toBeVisible();
  return { trigger, menu };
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
    providerId: "deepseek",
    name: "DeepSeek",
    protocol: "openai-chat",
    baseUrl: "http://127.0.0.1:1/v1",
    models: ["deepseek-flash"],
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
  const settings = page.locator(".model-settings-view");
  await settings.getByRole("tab", { name: "模型", exact: true }).click();
  await settings
    .getByRole("button", { name: "添加 AI 服务", exact: true })
    .first()
    .click();
  await page.getByRole("combobox", { name: "默认执行引擎" }).click();
  await expect(
    page.getByRole("option", { name: "Pi", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await settings
    .locator(".api-profile-list")
    .getByRole("button", { name: /编辑/ })
    .first()
    .click();
  const engine = page.getByRole("combobox", { name: "默认执行引擎" }).first();
  await engine.click();
  await page.getByRole("option", { name: "Pi", exact: true }).click();
  await capture(
    "api-default-runtime",
    page.locator(".model-service-ui-dialog"),
  );
  const modelRow = page.locator(
    ".service-model-list [data-model-id='deepseek-flash']",
  );
  await modelRow.locator(".yomni-model-card-title").click();
  await modelRow.getByRole("combobox", { name: "默认执行引擎" }).click();
  await page.getByRole("option", { name: "Yomni", exact: true }).click();
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
  await settings
    .locator(".api-profile-list")
    .getByRole("button", { name: /编辑/ })
    .first()
    .click();
  await expect(engine).toHaveText(/Pi/);
  await modelRow.locator(".yomni-model-card-title").click();
  await expect(
    modelRow.getByRole("combobox", { name: "默认执行引擎" }),
  ).toHaveText(/Yomni/);
  await page.keyboard.press("Escape");
  await settings.getByRole("tab", { name: "本地 CLI", exact: true }).click();
  report.checks.push("The API runtime selection saves and reopens as Pi");
  await openEditor(true);
  await scan(true);
  report.checks.push(
    "Real settings contributor discovers and fills the fixture executable through process permission checks",
  );
  await page.getByRole("button", { name: "获取列表", exact: true }).click();
  await expect(
    page.getByRole("switch", { name: "GPT-6.1-Sol", exact: true }),
  ).toBeVisible();
  await advancedFields(true, false);
  const quota = page.locator(".model-quota");
  await expect(quota.locator("summary")).toContainText("75%");
  await page.getByRole("switch", { name: "GPT-6.1-Sol", exact: true }).check();
  const editorDialog = page.getByRole("dialog");
  await expect(
    editorDialog.getByRole("combobox", { name: "认证方式" }),
  ).toHaveCount(0);
  const capabilities = editorDialog.locator(
    '[data-model-id="gpt-6.1-sol"] [role="img"][tabindex]',
  );
  await capabilities.focus();
  await expect(page.getByRole("tooltip")).toContainText("低 / 中 / 高");
  await expect(page.getByRole("tooltip")).toContainText("快速模式");
  await expect(
    editorDialog.locator(
      '[data-model-id="gpt-6.1-terra"] [role="img"][tabindex]',
    ),
  ).not.toHaveAttribute("aria-label", /快速模式/);
  await editorDialog.getByRole("textbox").first().focus();
  await page.mouse.move(1, 1);
  await capture(
    "cli-shared-model-list",
    page.locator(".model-service-ui-dialog"),
  );
  await quota.locator("summary").click();
  await expect(page.locator(".model-quota-details")).toContainText("75%");
  await capture("chinese-light-connected");
  await quota.locator("summary").click();
  await advancedFields(true, true);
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
  await page.getByRole("switch", { name: "GPT-6.1-Sol", exact: true }).check();
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await capture("chinese-light-list");
  await page.reload();
  const { trigger, menu } = await openComposerModels();
  await expect(trigger).toContainText("deepseek-flash");
  await expect(menu.locator(".picker-group-quota")).toHaveText("周剩余 75%");
  await capture("composer-light-models");
  const codex = menu.getByRole("button", { name: /^gpt-6\.1-sol$/i });
  await codex.click();
  await expect(menu).toBeVisible();
  await expect(trigger).toContainText("GPT-6.1-Sol", { ignoreCase: true });
  await expect(trigger).toContainText("跟随 CLI");
  const fast = menu.getByRole("switch", { name: "快速模式" });
  await fast.click();
  await expect(fast).toBeChecked();
  await menu.getByRole("button", { name: "供应商" }).click();
  await menu
    .locator(".picker-choices")
    .getByRole("button", { name: "Codex CLI" })
    .click();
  await expect(menu.locator(".picker-group")).toHaveCount(1);
  await capture("composer-light-codex-selected");
  await page.keyboard.press("Escape");
  await workspaceCall("appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 760, 740);
  await openComposerModels();
  await menu.getByRole("button", { name: /^deepseek-flash/ }).click();
  await expect(trigger).toContainText("deepseek-flash");
  const narrowPanel = menu.locator(".picker-config-flyout");
  await expect(narrowPanel).toBeVisible();
  await expect(narrowPanel).toHaveAttribute("data-side", "inset");
  await capture("composer-dark-narrow-models");
  await codex.press("Enter");
  await expect(menu).toBeVisible();
  await expect(trigger).toContainText("GPT-6.1-Sol", { ignoreCase: true });
  report.checks.push(
    "The chat composer switches from DeepSeek to a Codex CLI model through the actual slot, then switches back and selects Codex again by keyboard in the narrow dark window",
  );
  await page.keyboard.press("Escape");
  await openModels(true);
  await openEditor(true, true);
  await capture("cli-dark", page.locator(".model-service-ui-dialog"));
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
  await advancedFields(false, true);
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
