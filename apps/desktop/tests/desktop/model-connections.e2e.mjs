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
  await page.mouse.move(1, 1);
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
  const generalSelect = page.getByRole("combobox", {
    name: "设置打开方式",
    exact: true,
  });
  await expect(generalSelect).toBeVisible();
  assert.equal(Math.round((await generalSelect.boundingBox()).height), 30);
  await capture("shared-settings-light");
  await generalSelect.click();
  await capture("shared-settings-menu-light");
  await page.keyboard.press("Escape");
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
  const edit = page.getByRole("region", { name: "编辑模型", exact: true });
  await expect(edit).toBeVisible();
  const rowActions = page.locator(".yomni-model-management-actions");
  await expect(rowActions.getByRole("button")).toHaveCount(3);
  await expect(
    rowActions.getByRole("button", { name: "重置", exact: true }),
  ).toBeVisible();
  assert.ok((await rowActions.boundingBox()).y < (await edit.boundingBox()).y);
  await expect(
    page.getByRole("dialog", { name: "编辑模型", exact: true }),
  ).toHaveCount(0);
  await expect(
    edit.getByRole("button", { name: "应用", exact: true }),
  ).toHaveCount(0);
  const resetControl = rowActions.getByRole("button", {
    name: "重置",
    exact: true,
  });
  assert.equal(Math.round((await resetControl.boundingBox()).height), 28);
  const beforePress = await resetControl.boundingBox();
  await resetControl.hover();
  await page.mouse.down();
  await page.waitForTimeout(140);
  const pressed = await resetControl.boundingBox();
  assert.deepEqual(
    pressed,
    beforePress,
    "Press feedback must not move the button or hit target",
  );
  assert.equal(
    await resetControl.evaluate((el) => getComputedStyle(el, "::before").top),
    "1px",
  );
  await page.mouse.move(1, 1);
  await page.mouse.up();
  await capture("model-edit-light");
  const alias = edit.getByRole("textbox", { name: /显示名称|Display name/ });
  const images = edit.getByRole("combobox", { name: "图像输入", exact: true });
  assert.equal(Math.round((await alias.boundingBox()).height), 30);
  assert.equal(Math.round((await images.boundingBox()).height), 30);
  assert.ok(
    Math.abs((await alias.boundingBox()).y - (await images.boundingBox()).y) <
      1,
    "Stacked input and select must share a baseline",
  );
  report.checks.push(
    "Shared settings and model controls use consistent compact sizes; pressed feedback preserves the hit target",
  );
  await expect(images).not.toContainText("自动");
  await images.click();
  await expect(page.getByRole("option")).toHaveCount(2);
  await page.getByRole("option", { name: "支持", exact: true }).click();
  await expect(edit.locator(".model-edit-utilities")).toHaveCount(0);
  await alias.fill("DeepSeek · 工作");
  await edit.getByLabel("最大输出 token", { exact: true }).fill("16384");
  await page
    .getByRole("button", { name: "编辑模型", exact: true })
    .first()
    .click();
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
  assert.equal(
    (await call("profiles", "list")).find((item) => item.id === api.id)
      ?.modelBudgets?.["deepseek-chat"]?.maxOutputTokens,
    16384,
  );
  report.checks.push(
    "Model edit applies alias and budgets; dirty navigation prompts; save persists through public model service",
  );
  await page
    .locator(".model-connection-list")
    .getByRole("button", { name: /ChatGPT/ })
    .click();
  await page.getByRole("button", { name: "编辑模型", exact: true }).click();
  const accountEdit = page.getByRole("region", {
    name: "编辑订阅模型",
    exact: true,
  });
  await expect(
    accountEdit.getByRole("combobox", { name: "图像输入", exact: true }),
  ).toContainText("不支持");
  await accountEdit
    .getByLabel("显示名称", { exact: true })
    .fill("My subscription model");
  await accountEdit.getByLabel("最大输出 token", { exact: true }).fill("16000");
  await accountEdit.getByRole("button", { name: "保存", exact: true }).click();
  await expect(accountEdit).toHaveCount(0);
  await expect(page.locator(".model-connection-detail")).toContainText(
    "My subscription model",
  );
  await capture("account-model-edited-light");
  await page
    .locator(".model-connection-list")
    .getByRole("button", { name: /DeepSeek/ })
    .click();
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
  await page
    .locator(".model-connection-list")
    .getByRole("button", { name: /DeepSeek/ })
    .click();
  await page
    .getByRole("button", { name: "编辑模型", exact: true })
    .first()
    .click();
  await capture("model-edit-dark-narrow");
  await page
    .getByRole("button", { name: "编辑模型", exact: true })
    .first()
    .click();
  await page
    .locator(".model-connection-list")
    .getByRole("button", { name: /ChatGPT/ })
    .click();
  await page.getByRole("button", { name: "编辑模型", exact: true }).click();
  await capture("account-model-edit-dark-narrow");
  await page
    .getByRole("region", { name: "编辑订阅模型", exact: true })
    .getByRole("button", { name: "取消", exact: true })
    .click();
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
  const originalColor = await reasoning.evaluate(
    (el) =>
      getComputedStyle(el.querySelector(".yomni-effort-fill")).backgroundColor,
  );
  await reasoning.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(reasoning).toHaveAttribute("aria-valuetext", "中");
  await expect
    .poll(() =>
      reasoning.evaluate(
        (el) =>
          getComputedStyle(el.querySelector(".yomni-effort-fill"))
            .backgroundColor,
      ),
    )
    .not.toBe(originalColor);
  await expect(
    compact.getByRole("button", { name: "快速模式", exact: true }),
  ).toHaveCount(0);
  await compact
    .getByRole("button", { name: "恢复默认思考强度", exact: true })
    .click();
  await expect(reasoning).toHaveAttribute("aria-valuetext", "高");
  const bounds = await reasoning.boundingBox();
  await page.mouse.move(
    bounds.x + bounds.width - 8,
    bounds.y + bounds.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(bounds.x + 8, bounds.y + bounds.height / 2, {
    steps: 8,
  });
  await expect(reasoning).toHaveAttribute("data-dragging", "true");
  await page.mouse.up();
  await expect(reasoning).toHaveAttribute("aria-valuetext", "低");
  await capture("reasoning-low-dark");
  await reasoning.press("End");
  await expect(reasoning).toHaveAttribute("aria-valuetext", "高");
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.ok(
    parseFloat(
      await reasoning
        .locator(".yomni-effort-fill")
        .evaluate((el) => getComputedStyle(el).transitionDuration),
    ) <= 0.001,
  );
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(page.locator(".yomni-model-runtime-rows")).toHaveCount(0);
  const engineTrigger = compact.getByRole("button", {
    name: "运行引擎",
    exact: true,
  });
  await engineTrigger.click();
  const engines = page.getByRole("menu", { name: "运行引擎", exact: true });
  await expect(engines.getByRole("menuitemradio")).toHaveCount(2);
  await expect(engines).not.toContainText("默认");
  await expect(engines.locator('[data-logo-background="yomni"]')).toHaveCount(
    1,
  );
  await expect(engines.locator(".yomni-engine-pi")).toHaveCount(1);
  await capture("engine-menu-dark");
  await engines.getByRole("menuitemradio", { name: "Pi", exact: true }).click();
  await expect(engineTrigger.locator(".yomni-engine-pi")).toHaveCount(1);
  await engineTrigger.click();
  await expect(
    engines.getByRole("menuitemradio", { name: "Pi", exact: true }),
  ).toHaveAttribute("aria-checked", "true");
  await engines
    .getByRole("menuitemradio", { name: "Yomni", exact: true })
    .click();
  await expect(
    engineTrigger.locator('[data-logo-background="yomni"]'),
  ).toHaveCount(1);
  await capture("reasoning-engines-dark");
  await compact.getByRole("button", { name: "更换模型", exact: true }).click();
  await expect(page.locator(".yomni-model-picker-v2")).toBeVisible();
  await expect(page.locator(".yomni-model-card-model")).toHaveCount(0);
  await expect(page.locator(".yomni-model-choice-capabilities")).toHaveCount(0);
  const picker = page.locator(".yomni-model-picker-v2");
  await expect(picker.getByRole("combobox")).toHaveCount(0);
  await picker
    .getByRole("navigation")
    .getByRole("button", { name: "Ollama", exact: true })
    .click();
  await expect(picker.locator(".picker-model")).toHaveCount(2);
  await picker.getByRole("textbox", { name: /搜索模型/ }).fill("DeepSeek");
  await expect(picker.locator(".picker-model")).toHaveCount(2);
  await picker.getByRole("textbox", { name: /搜索模型/ }).fill("");
  await picker.getByRole("button", { name: "全部模型", exact: true }).click();
  await capture("model-picker-dark");
  await page.keyboard.press("Escape");
  await expect(page.locator(".yomni-model-card-model")).toBeFocused();
  await expect(page.locator(".yomni-model-picker-v2")).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.locator(".yomni-model-card-model").click();
  await expect(page.locator(".yomni-panel-transition-content")).toBeVisible();
  assert.ok(
    parseFloat(
      await compact.evaluate((el) => getComputedStyle(el).transitionDuration),
    ) <= 0.001,
  );
  await page.keyboard.press("Escape");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.locator(".yomni-model-card-model").click();

  await page.locator(".yomni-model-picker-view").focus();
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
    await page
      .locator(".model-connection-list")
      .getByRole("button", { name: /DeepSeek/ })
      .click();
    await page
      .getByRole("button", { name: "编辑模型", exact: true })
      .first()
      .click();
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
