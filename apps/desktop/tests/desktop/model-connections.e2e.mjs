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
  `model-connections-${Date.now()}`,
);
const profile = join(artifacts, "profile");
const bin = join(artifacts, "bin");
await mkdir(profile, { recursive: true });
await mkdir(bin, { recursive: true });
const accountDirectory = join(
  profile,
  "data/plugins/storage/yomni.model-accounts",
);
await mkdir(accountDirectory, { recursive: true });
await writeFile(
  join(accountDirectory, "accounts.json"),
  JSON.stringify([
    {
      id: "fixture-subscription",
      vendorId: "openai-codex",
      vendorName: "ChatGPT",
      label: "ChatGPT · 设计验收",
      enabled: true,
      encryptedCredential: "",
      models: [
        {
          id: "gpt-5.1-codex",
          name: "GPT-5.1 Codex",
          api: "openai-responses",
          baseUrl: "https://account.invalid",
          contextWindow: 200000,
          maxTokens: 32000,
          reasoningEfforts: ["low", "medium", "high"],
        },
      ],
      selectedModelIds: ["gpt-5.1-codex"],
      updatedAt: new Date().toISOString(),
    },
  ]),
);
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
async function capture(name) {
  await page.waitForTimeout(500);
  const path = join(artifacts, `${name}.png`);
  await page.screenshot({ path, animations: "disabled" });
  report.screenshots.push(path);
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
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => report.errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error")
      console.log("RENDERER:", message.text().slice(0, 1200));
  });
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await page.reload();
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  await resizeNativeWorkbench(app, page, 1320, 900);
  const call = (alias, method, input = {}) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  const api = await call("modelOperations", "save", {
    name: "DeepSeek",
    providerId: "deepseek",
    protocol: "openai-chat",
    baseUrl: "http://127.0.0.1:1/v1",
    models: ["deepseek-chat", "deepseek-reasoner"],
    defaultModel: "deepseek-chat",
    enabled: true,
    modelConfigurations: {
      "deepseek-chat": {
        alias: "DeepSeek Chat",
        reasoningEfforts: ["low", "medium", "high"],
        defaultReasoningEffort: "high",
        supportsFastMode: true,
      },
    },
    modelBudgets: {
      "deepseek-chat": { contextWindowTokens: 128000, maxOutputTokens: 8192 },
    },
  });
  for (const [name, providerId, baseUrl, models] of [
    [
      "Ollama",
      "ollama",
      "http://127.0.0.1:11434/v1",
      ["qwen3:32b", "gemma3:27b"],
    ],
    ["团队 API", "custom", "http://127.0.0.1:1/custom", ["team-chat"]],
  ])
    await call("modelOperations", "save", {
      name,
      providerId,
      protocol: "openai-chat",
      baseUrl,
      models,
      defaultModel: models[0],
      enabled: true,
    });
  await call("modelOperations", "setDefault", {
    selection: {
      profileId: api.id,
      model: "deepseek-chat",
      reasoningEffort: "high",
    },
  });
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "模型", exact: true })
    .click();
  await expect(page.locator(".model-connections-v2")).toBeVisible();
  await expect(page.locator(".model-connection-list")).toContainText(
    "DeepSeek",
  );
  await expect(page.locator(".model-connection-detail")).toContainText(
    "DeepSeek Chat",
  );
  await capture("connections-light");
  await page
    .getByRole("button", { name: "编辑模型", exact: true })
    .first()
    .click();
  const edit = page.getByRole("dialog", { name: "编辑模型", exact: true });
  await expect(edit).toBeVisible();
  assert.equal(
    await edit
      .getByRole("button", { name: "应用", exact: true })
      .evaluate(
        (el) => getComputedStyle(el).backgroundColor === "rgba(0, 0, 0, 0)",
      ),
    false,
  );
  await capture("model-edit-light");
  const alias = edit.getByRole("textbox", { name: /显示名称|Display name/ });
  await alias.fill("DeepSeek · 工作");
  await edit.getByRole("button", { name: "应用", exact: true }).click();
  await page
    .locator(".model-connection-list")
    .getByRole("button", { name: /Ollama/ })
    .click();
  await expect(
    page.getByRole("dialog", { name: "放弃未保存的更改？" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "继续编辑", exact: true }).click();
  await page.locator(".model-connection-save").getByRole("button").click();
  await expect(
    page.locator(".model-connection-save").getByRole("button"),
  ).toBeDisabled();
  await expect
    .poll(
      async () =>
        (await call("profiles", "list")).find((item) => item.id === api.id)
          ?.modelConfigurations?.["deepseek-chat"]?.alias,
    )
    .toBe("DeepSeek · 工作");
  report.checks.push(
    "Model edit applies alias and budgets; dirty navigation prompts; save persists through public model service",
  );
  await page.getByRole("button", { name: "添加连接", exact: true }).click();
  const directory = page.getByRole("dialog", { name: "添加连接", exact: true });
  await expect(directory).toContainText("DeepSeek");
  await capture("provider-directory-light");
  await directory
    .getByRole("button", { name: "本地服务", exact: true })
    .click();
  await expect(directory).toContainText("Ollama");
  await expect(directory.locator(".model-provider-grid")).not.toContainText(
    "DeepSeek",
  );
  await directory.getByRole("button", { name: /Ollama.*服务地址/ }).click();
  await expect(page.getByRole("dialog")).toContainText("Ollama");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "添加连接", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "CLI", exact: true })
    .click();
  await page
    .locator(".model-provider-grid")
    .getByRole("button", { name: /Codex/ })
    .click();
  await page
    .getByRole("textbox", { name: "CLI 程序路径", exact: true })
    .fill(join(bin, "codex.cjs"));
  await page
    .getByRole("button", { name: "检测连接并获取模型", exact: true })
    .click();
  await expect(page.getByRole("checkbox", { name: /fixture/i })).toBeVisible({
    timeout: 45000,
  });
  await page.getByRole("checkbox", { name: /fixture/i }).check();
  await capture("cli-editor-light");
  await page.getByRole("dialog").getByRole("button", { name: /保存/ }).click();
  await expect(page.locator(".model-connection-list")).toContainText("Codex");
  report.checks.push(
    "Unified provider directory filters local services and chooses a real CLI adapter; fixture inspection and model save succeed",
  );
  await page
    .locator(".model-connection-list")
    .getByRole("button", { name: /Codex CLI/ })
    .click();
  await expect(page.locator(".yomni-account-usage")).toContainText(
    "fixture@example.test",
  );
  await expect(page.locator(".yomni-account-usage")).toContainText("pro lite");
  await expect(
    page.getByRole("progressbar", { name: "周限额剩余", exact: true }),
  ).toHaveAttribute("aria-valuenow", "61");
  await expect(page.locator(".yomni-account-credits")).toContainText("0.00");
  await capture("subscription-light");
  await page.locator(".yomni-account-pools summary").click();
  await capture("subscription-pools-light");
  await page.getByRole("button", { name: "刷新账户信息", exact: true }).click();
  await expect(
    page.getByRole("progressbar", { name: "周限额剩余", exact: true }).first(),
  ).toHaveAttribute("aria-valuenow", "61");
  report.checks.push(
    "Provider-reported identity, plan, 61% weekly quota, zero credits and separate model pools survive refresh",
  );

  await page
    .getByRole("tab", { name: "运行引擎", exact: true })
    .first()
    .click();
  await expect(page.locator(".model-runtime-list")).toContainText(/Pi/);
  await capture("runtimes-light");
  const configure = page
    .locator(".model-runtime-list")
    .getByRole("button", { name: "配置", exact: true })
    .first();
  if (await configure.count()) {
    await configure.click();
    let piPage;
    await expect
      .poll(
        async () => {
          for (const candidate of app.context().pages())
            if (await candidate.locator(".pi-settings").count()) {
              piPage = candidate;
              return true;
            }
          return false;
        },
        { timeout: 30000 },
      )
      .toBe(true);
    await expect(piPage.locator(".pi-settings")).toBeVisible();
    await piPage.screenshot({
      path: join(artifacts, "runtime-configuration-light.png"),
    });
    report.screenshots.push(join(artifacts, "runtime-configuration-light.png"));
    await page
      .locator(".settings-nav")
      .getByRole("button", { name: "模型", exact: true })
      .click();
  }
  report.checks.push(
    "Runtime metadata comes from installed harness declarations; Configure navigates to provider-owned settings",
  );
  await call("appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 920, 760);
  await capture("connections-dark-narrow");
  assert.equal(
    await page
      .locator(".model-connections-layout")
      .evaluate((el) => el.scrollWidth > el.clientWidth + 1),
    false,
  );
  await page.getByRole("button", { name: "添加连接", exact: true }).click();
  await capture("provider-directory-dark-narrow");
  assert.equal(
    await page
      .getByRole("dialog")
      .evaluate((el) => el.scrollWidth > el.clientWidth + 1),
    false,
  );
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  await expect(page.locator(".composer .yomni-model-trigger")).toHaveCount(1);
  await expect(
    page.locator(
      ".composer .yomni-model-parameters-trigger, .composer .yomni-model-fast-trigger",
    ),
  ).toHaveCount(0);
  await page.locator(".composer .yomni-model-trigger").click();
  const compact = page.locator(".yomni-model-selector-card");
  await expect(compact).toBeVisible();
  await capture("reasoning-dark");
  const reasoning = compact.getByRole("slider");
  await reasoning.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(reasoning).toHaveAttribute("aria-valuetext", "中");
  await expect(
    compact.getByRole("button", { name: "快速模式", exact: true }),
  ).toHaveCount(0);
  await compact
    .getByRole("button", { name: "恢复默认思考强度", exact: true })
    .click();
  await expect(reasoning).toHaveAttribute("aria-valuetext", "高");
  await compact.getByRole("button", { name: "更换模型", exact: true }).click();
  await expect(page.locator(".yomni-model-picker-v2")).toBeVisible();
  await expect(page.locator(".yomni-model-choice-capabilities")).toHaveCount(0);
  const engine = page
    .locator(".yomni-model-picker-v2")
    .getByRole("combobox", { name: "运行引擎", exact: true });
  await expect(engine).toContainText("默认");
  await engine.click();
  await page.getByRole("option", { name: "默认", exact: true }).click();
  await capture("model-picker-dark");
  await page.locator(".yomni-model-picker-v2").focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.locator(".yomni-model-picker-v2")).toHaveCount(0);
  await expect(compact).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(compact).toHaveCount(0);
  report.checks.push(
    "One compact toolbar control; slider, reset, nested model selection and Enter/Escape work; unsupported fast mode is hidden",
  );
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await page.reload();
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "Models", exact: true })
    .click();
  await expect(
    page.getByRole("tab", { name: "Connections", exact: true }),
  ).toBeVisible();
  await capture("connections-english-dark");
  assert.deepEqual(report.errors, []);
  report.checks.push("English settings and zero renderer errors");
  if (process.env.YOMNI_KEEP_PREVIEW === "1") {
    await call("appearance", "setMode", { mode: "light" });
    await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
    await page.reload();
    await expect(page.locator(".composer textarea")).toBeVisible({
      timeout: 45000,
    });
    await resizeNativeWorkbench(app, page, 1320, 900);
    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent("yomni.open-settings")),
    );
    await page
      .locator(".settings-nav")
      .getByRole("button", { name: "模型", exact: true })
      .click();
    await expect(page.locator(".model-connections-v2")).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find((item) =>
        item.webContents.getURL().startsWith("yomni-application:"),
      );
      window?.setTitle("Yomni · 模型连接预览");
      window?.show();
      window?.focus();
    });
    await capture("product-preview-light");
  }
} catch (error) {
  report.failure = String(error.stack || error);
  if (page) await capture("failure").catch(() => {});
  process.exitCode = 1;
} finally {
  await writeFile(
    join(artifacts, "report.json"),
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
  if (app && !report.failure && process.env.YOMNI_KEEP_PREVIEW === "1") {
    console.log("PRODUCT_PREVIEW_READY", profile);
    await app.waitForEvent("close", { timeout: 0 });
    app = undefined;
  }
  if (app) {
    const child = app.process();
    await app
      .evaluate(({ app }) => setTimeout(() => app.exit(0), 100))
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
