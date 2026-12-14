import assert from "node:assert/strict";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { nativeContributionCall, workbenchPage } from "./native-services.mjs";
import {
  expectNativeWorkbenchViewport,
  resizeNativeWorkbench,
} from "./native-window.mjs";

const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = join(
  host,
  "artifacts/desktop",
  `model-connections-${Date.now()}`,
);
const profile = join(artifacts, "profile");
const bin = join(artifacts, "bin");
const cliHome = join(artifacts, "codex-home");
await mkdir(profile, { recursive: true });
await mkdir(bin, { recursive: true });
await mkdir(cliHome, { recursive: true });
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
  CODEX_HOME: cliHome,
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
async function capture(name, region) {
  await page.mouse.move(1, 1);
  await page.waitForTimeout(500);
  const path = join(artifacts, `${name}.png`);
  await page.screenshot({ path, animations: "disabled" });
  report.screenshots.push(path);
  if (region) {
    const detail = join(artifacts, `${name}-detail.png`);
    await region.screenshot({ path: detail, animations: "disabled" });
    report.screenshots.push(detail);
  }
}
async function expectProviderAlignment() {
  const bounds = await page.evaluate(() => {
    const rect = (selector) => {
      const { x, right, width } = document
        .querySelector(selector)
        .getBoundingClientRect();
      return { x, right, width };
    };
    return {
      workspace: rect(".settings-content"),
      heading: rect(".model-connections-v2 .yomni-settings-heading"),
      search: rect(".connection-switcher"),
      page: rect(".model-connections-v2 > .yomni-settings-page"),
    };
  });
  const left = bounds.heading.x - bounds.workspace.x;
  const right = bounds.workspace.right - bounds.heading.right;
  assert.ok(Math.abs(left - right) <= 1, "Model settings stay centered");
  assert.ok(
    bounds.heading.width <= 980 && bounds.page.width >= bounds.heading.width,
  );

  assert.ok(Math.abs(bounds.heading.x - bounds.search.x) <= 1);
}
try {
  app = await electron.launch({
    args: [join(host, "tests/desktop/model-connections-bootstrap.mjs")],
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
    apiKey: "fixture-deepseek-key",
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
  const vectorProfile = await call("modelOperations", "save", {
    name: "OpenAI · 向量",
    purpose: "embedding",
    providerId: "openai",
    protocol: "openai-chat",
    baseUrl: "http://127.0.0.1:1/v1",
    apiKey: "fixture-vector-key",
    models: ["text-embedding-3-small"],
    manualModels: ["text-embedding-3-small"],
    defaultModel: "text-embedding-3-small",
    enabled: true,
  });
  await app.evaluate((_, id) => {
    globalThis.providerUsageFixtures = {
      [id]: {
        state: "ready",
        providerName: "DeepSeek",
        dashboardUrl: "https://platform.deepseek.com/usage",
        observedAt: Date.now(),
        available: true,
        balances: [
          { currency: "CNY", total: "1.70", toppedUp: "1.70", granted: "0.00" },
        ],
      },
    };
  }, api.id);
  const codingFixtures = [
    {
      name: "Kimi Code",
      providerId: "kimi-coding",
      baseUrl: "https://api.kimi.com/coding/v1",
      model: "kimi-k2.5",
      plan: "Pro",
      windows: [
        {
          id: "limit_5h",
          minutes: 300,
          remainingPercent: 78,
          resetsAt: Date.now() + 7200000,
        },
        {
          id: "limit_7d",
          minutes: 10080,
          remainingPercent: 55,
          resetsAt: Date.now() + 259200000,
        },
        { id: "limit_month_code", remainingPercent: 0 },
      ],
    },
    {
      name: "GLM Coding Plan",
      providerId: "glm-coding-plan-cn",
      baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
      model: "glm-5",
      plan: "Max",
      windows: [
        {
          id: "five-hour",
          minutes: 300,
          remainingPercent: 17,
          resetsAt: Date.now() + 3600000,
        },
        {
          id: "weekly",
          minutes: 10080,
          remainingPercent: 66,
          resetsAt: Date.now() - 60000,
        },
      ],
    },
    {
      name: "OpenCode Go",
      providerId: "opencode-go-plan",
      baseUrl: "https://opencode.ai/zen/go/v1",
      model: "opencode-go",
      plan: "Go",
      windows: [
        { id: "rolling", minutes: 300, remainingPercent: 100 },
        { id: "weekly", minutes: 10080, remainingPercent: 42 },
        { id: "monthly", remainingPercent: 75 },
      ],
    },
  ];
  for (const fixture of codingFixtures) {
    const saved = await call("modelOperations", "save", {
      name: fixture.name,
      providerId: fixture.providerId,
      baseUrl: fixture.baseUrl,
      protocol: "openai-chat",
      models: [fixture.model],
      defaultModel: fixture.model,
      enabled: true,
    });
    await app.evaluate(
      (_, input) => {
        globalThis.providerUsageFixtures[input.id] = input.value;
      },
      {
        id: saved.id,
        value: {
          state: "ready",
          providerName: fixture.name,
          dashboardUrl:
            fixture.providerId === "kimi-coding"
              ? "https://www.kimi.com/code/console"
              : fixture.providerId === "glm-coding-plan-cn"
                ? "https://www.bigmodel.cn/coding-plan/personal/usage"
                : "https://opencode.ai/console",
          observedAt: Date.now(),
          account: {
            state: "ready",
            plan: fixture.plan,
            observedAt: Date.now(),
            windows: fixture.windows,
          },
        },
      },
    );
  }
  for (const [name, providerId, baseUrl, models] of [
    [
      "Ollama",
      "ollama",
      "http://127.0.0.1:11434/v1",
      ["qwen3:32b", "gemma3:27b"],
    ],
    [
      "团队 API",
      "custom",
      "http://127.0.0.1:1/custom",
      ["team-chat", "qwen3:32b"],
    ],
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
  assert.equal(Math.round((await generalSelect.boundingBox()).height), 31);
  await capture("shared-settings-light");
  await generalSelect.click();
  await capture("shared-settings-menu-light");
  await page.keyboard.press("Escape");
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "模型与账户", exact: true })
    .click();
  const providerList = page.locator(
    ".connection-switcher .yomni-tabs-underline",
  );
  const pickProvider = (name) =>
    providerList.getByRole("tab", { name }).first().click();
  await expect(providerList).toContainText("DeepSeek");
  await pickProvider(/DeepSeek/);
  await capture("models-overview-light");
  const overview = page.locator(".model-overview");
  const newChats = overview.getByRole("button", {
    name: "新对话",
    exact: true,
  });
  await expect(newChats).toContainText("DeepSeek Chat");
  await pickProvider(/团队 API/);
  await expect(page.locator(".model-connection-detail")).toContainText(
    "team-chat",
  );

  await expect(newChats).toContainText("DeepSeek Chat");
  await newChats.click();
  const picker = page.getByRole("listbox", { name: "新对话" });
  const modelSearch = page.getByRole("searchbox", { name: "搜索模型或连接" });
  await expect(modelSearch).toBeFocused();
  await modelSearch.fill("team-chat");
  await expect(picker.getByRole("option")).toHaveCount(1);
  await modelSearch.press("Enter");
  await expect(picker).toBeHidden();
  await expect(newChats).toContainText("team-chat");
  await pickProvider(/DeepSeek/);
  await expect(newChats).toContainText("team-chat");
  await newChats.click();
  await picker.getByText("DeepSeek Chat", { exact: true }).first().click();

  await expect(newChats).toContainText("DeepSeek Chat");
  report.checks.push(
    "Preview preserves the default until explicitly selected and the picker closes after switching",
  );

  await expect(
    page.locator(".connection-switcher .yomni-tabs-underline"),
  ).toContainText("DeepSeek");
  await expect(page.locator(".model-connection-detail")).toContainText(
    "DeepSeek Chat",
  );
  await expect(
    page.locator(".model-connection-detail").getByRole("tab"),
  ).toHaveCount(0);
  await expect(
    page
      .locator(".model-overview-primary")
      .getByRole("region", { name: "提供商用量", exact: true }),
  ).toContainText("1.70");
  await expect(
    page
      .getByRole("region", { name: "提供商用量" })
      .getByRole("link", { name: "用量", exact: true }),
  ).toHaveAttribute("href", "https://platform.deepseek.com/usage");
  assert.equal(
    await page
      .getByRole("region", { name: "提供商用量" })
      .getByRole("link", { name: "用量", exact: true })
      .evaluate((el) => getComputedStyle(el).textDecorationLine),
    "none",
  );
  await pickProvider(/ChatGPT/);
  await expect(overview.locator('[data-status="signed-out"]')).toBeVisible();
  const catalog = page.locator(".studio-catalog");
  const spec = page.getByRole("button", { name: "全部规格", exact: true });
  await spec.click();
  const specList = page.getByRole("listbox", { name: "全部规格" });
  await expect(specList).toBeVisible();
  await capture("catalog-filter-light");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(spec).toHaveText("1M 及以上");
  await expect(catalog.getByRole("switch")).toHaveCount(0);
  await spec.click();
  await expect(specList).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(spec).toBeFocused();
  await expect(spec).toHaveText("1M 及以上");
  await spec.click();
  await specList.getByRole("option", { name: "全部规格" }).click();
  const toggle = catalog.getByRole("switch").first();
  await expect(toggle).toBeVisible();
  await expect.poll(async () => (await toggle.boundingBox())?.width).toBe(30);
  const track = await toggle.boundingBox(),
    thumb = await toggle.locator(".yomni-switch-thumb").boundingBox();
  assert.equal(track.width, 30);
  assert.equal(track.height, 17);
  assert.ok(
    Math.abs(track.x + track.width - thumb.x - thumb.width - 2.5) < 0.1,
  );
  report.checks.push(
    "Grouped model search, keyboard filtering and Escape preserve focus and switch alignment",
  );
  await pickProvider(/DeepSeek/);
  await expect(providerList.getByRole("tab").first()).toBeVisible();

  const addProvider = page.getByRole("button", {
    name: "新增供应商",
    exact: true,
  });
  await expect(addProvider).toHaveCount(1);
  await expectProviderAlignment();
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()
      .find((window) => {
        const url = window.webContents.getURL();
        return (
          url.startsWith("yomni-application:") &&
          new URL(url).pathname.endsWith("/index.html")
        );
      })
      ?.maximize();
  });
  await expectNativeWorkbenchViewport(app, page);
  await expectProviderAlignment();
  await expect(addProvider).toBeInViewport();
  await capture("connections-maximized-light");
  await resizeNativeWorkbench(app, page, 1320, 900);
  await expectProviderAlignment();
  report.checks.push(
    "Models share the centered settings column in ordinary and maximized windows",
  );
  await expect(
    page
      .locator(".yomni-settings-heading")
      .getByRole("button", { name: "新增供应商", exact: true }),
  ).toBeVisible();
  const originalProviderCount = await providerList.getByRole("tab").count();

  async function reloadProviderSettings() {
    await page.reload();
    await expect(page.locator(".composer textarea")).toBeVisible({
      timeout: 45000,
    });
    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent("yomni.open-settings")),
    );
    await page
      .locator(".settings-nav")
      .getByRole("button", { name: "模型与账户", exact: true })
      .click();
    await pickProvider(/DeepSeek/);
    await expect(
      page.locator(".connection-switcher .yomni-tabs-underline"),
    ).toContainText("DeepSeek");
  }
  const overflowProfiles = [];
  for (let index = 0; index < 18; index++) {
    overflowProfiles.push(
      await call("modelOperations", "save", {
        name: `Layout fixture ${index + 1}`,
        providerId: "custom",
        protocol: "openai-chat",
        baseUrl: "http://127.0.0.1:1/layout-fixture",
        models: ["fixture-model"],
        defaultModel: "fixture-model",
      }),
    );
  }

  // External fixture writes use the normal initial load; UI edits refresh through their save handler.
  await reloadProviderSettings();
  await expect(providerList.getByRole("tab")).toHaveCount(
    originalProviderCount + overflowProfiles.length,
  );
  const rail = providerList.locator(".yomni-tabs-scroll");
  expect(await rail.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(
    true,
  );
  await pickProvider(/ONNX/);
  await expect(overview.locator(".model-overview-primary")).toContainText(
    "ONNX",
  );
  await expect(page.locator(".local-embedding-models")).toBeVisible();
  await expect(addProvider).toBeInViewport();
  await capture("provider-tabs-scroll-light");

  const revealFilters = async () => {
    const button = page.getByRole("button", {
      name: /搜索与筛选供应商|Search and filter providers/,
    });
    if ((await button.getAttribute("aria-expanded")) === "false")
      await button.click();
  };
  await revealFilters();
  const providerSearch = page.getByRole("textbox", {
    name: "搜索供应商",
    exact: true,
  });
  await expect(providerList).toContainText("ChatGPT");
  await expect(providerList).toContainText("ONNX");

  await providerSearch.fill("Ollama");
  await expect(providerList.getByRole("tab")).toHaveCount(1);
  await expect(page.locator(".model-overview-identity h2")).toHaveText(
    "Ollama",
  );
  await providerSearch.fill("layout-no-matches");
  await expect(page.locator(".model-connections-empty")).toBeVisible();
  await expect(page.locator(".model-overview-identity")).toHaveCount(0);
  await expect(addProvider).toBeInViewport();
  await addProvider.click();
  await expect(
    page.getByRole("dialog", { name: "新增供应商", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await providerSearch.fill("");
  for (const profile of overflowProfiles)
    await call("modelOperations", "delete", { id: profile.id });
  await reloadProviderSettings();
  await expect(providerList.getByRole("tab")).toHaveCount(
    originalProviderCount,
  );

  await revealFilters();
  const purposeFilters = page.locator(".connection-filters");
  await purposeFilters.getByRole("tab", { name: "向量", exact: true }).click();
  await expect(providerList).toContainText("OpenAI · 向量");
  await expect(providerList).not.toContainText("DeepSeek");
  await expect(page.locator(".model-connection-detail")).toContainText(
    "text-embedding-3-small",
  );
  await page.getByRole("button", { name: "编辑模型", exact: true }).click();
  const vectorEdit = page.getByRole("region", {
    name: "编辑模型",
    exact: true,
  });
  await expect(vectorEdit.getByRole("textbox")).toHaveCount(1);
  await expect(vectorEdit.getByRole("combobox")).toHaveCount(0);
  await vectorEdit
    .getByLabel("显示名称", { exact: true })
    .fill("Search embedding");
  await providerSearch.fill("ONNX");
  await expect(
    page.getByRole("dialog", { name: "放弃未保存的更改？", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "继续编辑", exact: true }).click();
  await expect(providerSearch).toHaveValue("");
  await expect(vectorEdit.getByLabel("显示名称", { exact: true })).toHaveValue(
    "Search embedding",
  );
  await purposeFilters.getByRole("tab", { name: "对话", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "放弃未保存的更改？", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "继续编辑", exact: true }).click();
  const saveModels = page
    .locator(".service-model-toolbar")
    .getByRole("button", { name: "保存服务", exact: true });
  await saveModels.click();
  await expect(saveModels).toHaveCount(0);
  const savedVector = (await call("profiles", "list")).find(
    (value) => value.id === vectorProfile.id,
  );
  assert.equal(savedVector.purpose, "embedding");
  assert.equal(
    savedVector.modelConfigurations["text-embedding-3-small"].alias,
    "Search embedding",
  );
  await capture("embedding-details-light");
  await addProvider.click();
  const embeddingDirectory = page.getByRole("dialog", {
    name: "新增供应商",
    exact: true,
  });
  await expect(
    embeddingDirectory.getByRole("button", { name: "向量模型", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    embeddingDirectory.locator(".model-provider-grid"),
  ).not.toContainText("ChatGPT");
  await capture("embedding-directory-light");
  await embeddingDirectory
    .locator(".model-featured")
    .getByRole("button", { name: /OpenAI/ })

    .click();
  const newVector = page.getByRole("dialog");
  await newVector
    .getByLabel("API 密钥", { exact: true })
    .fill("fixture-new-vector");
  await newVector
    .getByRole("button", { name: "添加模型", exact: true })
    .click();
  await newVector
    .locator(".service-custom-model input")
    .fill("text-embedding-3-large");
  await newVector
    .locator(".service-custom-model")
    .getByRole("button", { name: "添加模型", exact: true })
    .click();
  await newVector
    .getByRole("button", { name: "保存服务", exact: true })
    .click();
  await expect(newVector).toHaveCount(0);
  const addedVector = (await call("profiles", "list")).find(
    (value) => value.id !== vectorProfile.id && value.purpose === "embedding",
  );
  assert.ok(addedVector?.hasApiKey);
  assert.deepEqual(addedVector.models, ["text-embedding-3-large"]);
  await call("modelOperations", "delete", { id: addedVector.id });
  await pickProvider(/ONNX/);
  await expect(page.locator(".local-embedding-models")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "连接操作", exact: true }),
  ).toHaveCount(0);
  await capture("local-embedding-details-light");
  await reloadProviderSettings();
  await expect(addProvider).toBeVisible();
  report.checks.push(
    "Provider tabs keeps add and search together through overflow and empty search; chat, remote embeddings and local ONNX share the workspace, preserve purpose, inline edits and dirty navigation",
  );
  await page.getByRole("button", { name: "连接操作", exact: true }).click();
  await capture("connection-actions-light");
  await page.getByRole("menuitem", { name: "重命名", exact: true }).click();
  const rename = page.getByRole("dialog", { name: "重命名连接", exact: true });
  await rename.getByLabel("连接名称", { exact: true }).fill("DeepSeek · 工作");
  await rename.getByRole("button", { name: "保存", exact: true }).click();
  await expect(rename).toHaveCount(0);
  await expect(page.locator(".model-overview-identity h2")).toHaveText(
    "DeepSeek · 工作",
  );
  await page
    .locator(".model-overview")
    .getByRole("button", { name: /^连接设置/ })
    .click();
  const connectionDialog = page.getByRole("dialog", {
    name: "编辑连接设置",
    exact: true,
  });
  await expect(connectionDialog).toBeVisible();
  await expect(connectionDialog.getByRole("combobox")).toHaveCount(0);
  await expect(connectionDialog.getByRole("textbox")).toHaveCount(2);
  await expect(
    connectionDialog.getByLabel("API 密钥", { exact: true }),
  ).toHaveValue("");

  await expect(connectionDialog.locator(".service-models-editor")).toHaveCount(
    0,
  );
  await capture("edit-connection-light");
  await connectionDialog
    .getByRole("button", { name: "保存服务", exact: true })
    .click();
  await expect(connectionDialog).toHaveCount(0);
  const savedConnection = (await call("profiles", "list")).find(
    (item) => item.id === api.id,
  );
  assert.equal(savedConnection.name, "DeepSeek · 工作");
  assert.equal(savedConnection.hasApiKey, true);
  assert.deepEqual(savedConnection.models, [
    "deepseek-chat",
    "deepseek-reasoner",
  ]);
  assert.equal(
    savedConnection.modelBudgets["deepseek-chat"].maxOutputTokens,
    8192,
  );
  report.checks.push(
    "Compact connection sidebar, provider balance and console link; header menu renames through the owner and edits connections without detail tabs",
  );
  for (const fixture of codingFixtures) {
    await page
      .locator(".connection-switcher .yomni-tabs-underline")
      .getByRole("tab", { name: new RegExp(fixture.name) })
      .click();
    await expect(
      page
        .getByRole("region", { name: "提供商用量", exact: true })
        .getByRole("progressbar"),
    ).toHaveCount(fixture.windows.length);
    const usage = page.getByRole("region", { name: "提供商用量", exact: true });
    for (const [index, window] of fixture.windows.entries()) {
      const row = usage.locator(".yomni-account-quota-row").nth(index);
      const meter = row.getByRole("progressbar");
      await expect(meter).toHaveAttribute(
        "aria-valuenow",
        String(window.remainingPercent),
      );
      await expect(row.locator(".yomni-account-quota-remaining")).toHaveText(
        `剩余 ${window.remainingPercent}%`,
      );
      const geometry = await meter.evaluate((el) => ({
        track: el.getBoundingClientRect().width,
        filled: el
          .querySelector(".yomni-account-quota-fill")
          .getBoundingClientRect().width,
      }));
      assert.ok(
        Math.abs(
          geometry.filled / geometry.track - window.remainingPercent / 100,
        ) < 0.01,
        "Striped fill reflects remaining quota, including zero and full allowance",
      );
      await expect(row.locator("time")).toHaveCount(
        window.resetsAt === undefined ? 0 : 1,
      );
      if (window.resetsAt !== undefined && window.resetsAt < Date.now()) {
        await expect(row.locator("time")).toHaveText("待刷新");
        await expect(meter).toHaveAttribute("data-expired", "true");
      }
      if (window.remainingPercent <= 20) {
        await expect(row).toHaveAttribute("data-low", "true");
      }
    }
    await capture(`provider-${fixture.providerId}-light`);
  }
  report.checks.push(
    "Segmented quota meters preserve remaining percentages, zero/full/low allowance, expired reset state and absent reset timestamps",
  );
  await page
    .locator(".connection-switcher .yomni-tabs-underline")
    .getByRole("tab", { name: /DeepSeek/ })
    .click();
  await app.evaluate((_, id) => {
    globalThis.providerUsageFixtures[id] = {
      state: "unavailable",
      providerName: "DeepSeek",
      dashboardUrl: "https://platform.deepseek.com/usage",
      error: "auth",
    };
  }, api.id);
  await page.getByRole("button", { name: "刷新用量", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "提供商用量", exact: true }),
  ).toContainText("密钥已失效");
  await capture("provider-usage-error-light");
  await app.evaluate((_, id) => {
    globalThis.providerUsageFixtures[id] = {
      state: "ready",
      providerName: "DeepSeek",
      dashboardUrl: "https://platform.deepseek.com/usage",
      observedAt: Date.now(),
      available: true,
      balances: [
        { currency: "CNY", total: "1.70", toppedUp: "1.70", granted: "0.00" },
      ],
    };
  }, api.id);
  await page.getByRole("button", { name: "刷新用量", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "提供商用量", exact: true }),
  ).toContainText("1.70");
  report.checks.push(
    "DeepSeek balance and refresh error recovery; Kimi Code, GLM and OpenCode Go retain their separate allowance windows",
  );
  await capture(
    "connections-light",
    page.locator(".model-connections-v2 > .yomni-settings-page"),
  );
  await page
    .getByRole("button", { name: "编辑模型", exact: true })
    .first()
    .click();
  const edit = page.getByRole("region", { name: "编辑模型", exact: true });
  await expect(edit).toBeVisible();
  const displayName = edit.getByRole("textbox", {
    name: /显示名称|Display name/,
  });
  await displayName.fill("Discarded alias");
  await page
    .locator(".service-model-toolbar")
    .getByRole("button", { name: "取消", exact: true })
    .click();
  await expect(saveModels).toHaveCount(0);
  await expect(page.locator('[data-model-id="deepseek-chat"]')).toContainText(
    "DeepSeek Chat",
  );
  await page
    .locator('[data-model-id="deepseek-chat"]')
    .getByRole("button", { name: "编辑模型", exact: true })
    .click();
  await expect(displayName).toHaveValue("DeepSeek Chat");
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
  const reasoningButtons = edit
    .locator(".yomni-model-option-group")
    .first()
    .getByRole("button");
  await reasoningButtons.first().focus();
  await page.keyboard.press("End");
  await expect(reasoningButtons.last()).toBeFocused();
  await page.keyboard.press("Home");
  await expect(reasoningButtons.first()).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(reasoningButtons.nth(1)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(reasoningButtons.nth(1)).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Space");
  await expect(reasoningButtons.nth(1)).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("ArrowLeft");
  await expect(reasoningButtons.first()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(reasoningButtons.first()).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await reasoningButtons.last().click();
  report.checks.push(
    "Yomni choice buttons support Home/End, arrows, Enter and Space without clearing the selected choice",
  );
  await capture("model-edit-light");
  const alias = displayName;
  const images = edit.getByRole("combobox", { name: "图像输入", exact: true });
  assert.equal(Math.round((await alias.boundingBox()).height), 36);
  assert.equal(Math.round((await images.boundingBox()).height), 36);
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
    .locator(".connection-switcher .yomni-tabs-underline")
    .getByRole("tab", { name: /Ollama/ })
    .click();
  await expect(
    page.getByRole("dialog", { name: "放弃未保存的更改？" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "继续编辑", exact: true }).click();
  await saveModels.click();
  await expect(saveModels).toHaveCount(0);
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
  assert.equal(
    (await call("profiles", "list")).find((item) => item.id === api.id)?.name,
    "DeepSeek · 工作",
  );
  report.checks.push(
    "Model edit applies alias and budgets; dirty navigation prompts; save persists through public model service",
  );
  await page
    .locator(".connection-switcher .yomni-tabs-underline")
    .getByRole("tab", { name: /ChatGPT/ })
    .click();
  await page.getByRole("button", { name: "编辑模型", exact: true }).click();
  const accountEdit = page.getByRole("region", {
    name: "编辑订阅模型",
    exact: true,
  });
  await expect(accountEdit.locator(".model-edit-utilities")).toHaveCount(0);
  await expect(
    page.locator(".yomni-model-management-actions").getByRole("button"),
  ).toHaveCount(3);
  assert.ok(
    (await page.locator(".yomni-model-management-actions").boundingBox()).y <
      (await accountEdit.boundingBox()).y,
  );
  await capture("account-model-edit-light");
  await expect(
    accountEdit.getByRole("combobox", { name: "图像输入", exact: true }),
  ).toContainText("不支持");
  await accountEdit
    .getByLabel("显示名称", { exact: true })
    .fill("My subscription model");
  await accountEdit.getByLabel("最大输出 token", { exact: true }).fill("16000");
  await page
    .locator(".yomni-model-management-actions")
    .getByRole("button", { name: "保存", exact: true })
    .click();
  await expect(accountEdit).toHaveCount(0);
  await expect(page.locator(".model-connection-detail")).toContainText(
    "My subscription model",
  );
  await capture("account-model-edited-light");
  await page
    .locator(".connection-switcher .yomni-tabs-underline")
    .getByRole("tab", { name: /DeepSeek/ })
    .click();
  await page.getByRole("button", { name: "新增供应商", exact: true }).click();
  const directory = page.getByRole("dialog", {
    name: "新增供应商",
    exact: true,
  });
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
  await page.getByRole("button", { name: "新增供应商", exact: true }).click();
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
  await expect(
    page.locator(".connection-switcher .yomni-tabs-underline"),
  ).toContainText("Codex");
  report.checks.push(
    "Unified provider directory filters local services and chooses a real CLI adapter; fixture inspection and model save succeed",
  );
  await page
    .locator(".connection-switcher .yomni-tabs-underline")
    .getByRole("tab", { name: /Codex CLI/ })
    .click();
  await expect(page.locator(".yomni-account-usage")).toContainText(
    "fixture@example.test",
  );
  await expect(page.locator(".yomni-account-usage")).toContainText("pro lite");
  await expect(
    overview.getByRole("button", {
      name: "执行引擎",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("progressbar", { name: "周限额剩余", exact: true }),
  ).toHaveAttribute("aria-valuenow", "61");
  await expect(page.locator(".yomni-account-credits")).toContainText("0.00");
  await page.locator(".yomni-account-usage time").first().focus();
  await expect(page.getByRole("tooltip")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await capture("subscription-light");
  await page.locator(".yomni-account-pools summary").click();
  const quotaIds = await page
    .locator(".yomni-account-usage svg [id]")
    .evaluateAll((elements) => elements.map((el) => el.id));
  assert.equal(
    new Set(quotaIds).size,
    quotaIds.length,
    "Account and independent pool masks have unique IDs",
  );
  await capture("subscription-pools-light");
  await page.getByRole("button", { name: "刷新账户信息", exact: true }).click();
  await expect(
    page.getByRole("progressbar", { name: "周限额剩余", exact: true }).first(),
  ).toHaveAttribute("aria-valuenow", "61");
  report.checks.push(
    "Provider-reported identity, plan, 61% weekly quota, zero credits and separate model pools survive refresh",
  );

  await expect(
    page.getByRole("tab", { name: "运行引擎", exact: true }),
  ).toHaveCount(0);
  await call("appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 920, 760);
  await expect(providerList).toBeVisible();
  await expect(overview).toBeVisible();

  const quotaRows = page.locator(".studio-account .studio-quota");
  await expect(quotaRows.first().locator(".studio-meter i")).toHaveCount(72);
  await expect(quotaRows.first().locator("[data-filled=true]")).toHaveCount(44);
  const firstQuota = await quotaRows.nth(0).boundingBox();
  const secondQuota = await quotaRows.nth(1).boundingBox();
  assert.ok(
    secondQuota.y >= firstQuota.y + firstQuota.height - 1 ||
      secondQuota.x >= firstQuota.x + firstQuota.width - 1,
    "Quota windows fit side by side or wrap to separate rows without overlap",
  );
  assert.equal(
    await page
      .locator(".studio-account .studio-measure")
      .evaluate((el) => el.scrollWidth > el.clientWidth + 1),
    false,
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.ok(
    parseFloat(
      await quotaRows
        .first()
        .locator(".studio-meter i")
        .first()
        .evaluate((el) => getComputedStyle(el).animationDuration),
    ) <= 0.001,
  );
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await capture("connections-dark-narrow");

  await page
    .locator(".connection-switcher .yomni-tabs-underline")
    .getByRole("tab", { name: /DeepSeek/ })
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
    .locator(".connection-switcher .yomni-tabs-underline")
    .getByRole("tab", { name: /ChatGPT/ })
    .click();
  await page.getByRole("button", { name: "编辑模型", exact: true }).click();
  await capture("account-model-edit-dark-narrow");
  await page
    .locator(".yomni-model-management-actions")
    .getByRole("button", { name: "取消", exact: true })
    .click();
  assert.equal(
    await page
      .locator(".model-connections-v2")
      .evaluate((el) => el.scrollWidth > el.clientWidth + 1),
    false,
  );

  await page.getByRole("button", { name: "新增供应商", exact: true }).click();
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
  const query = compact.getByRole("textbox", { name: /搜索模型/ });
  const trigger = page.locator(".composer .yomni-model-trigger");
  await expect(query).toBeFocused();
  await expect(compact.getByRole("slider")).toHaveCount(0);
  await capture("model-picker-dark", compact);
  const effort = compact.getByRole("button", { name: "思考强度", exact: true });
  await effort.click();
  const reasoning = compact.getByRole("slider");
  await capture("reasoning-dark", compact);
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
  await effort.click();
  const engineTrigger = compact.getByRole("button", {
    name: "运行引擎",
    exact: true,
  });
  await engineTrigger.click();
  const engines = page.getByRole("menu", { name: "运行引擎", exact: true });
  const codexEngine = engines.getByRole("menuitemradio", {
    name: /Codex.*兼容/,
  });
  const nativeEngine = engines.getByRole("menuitemradio", {
    name: /Yomni.*直连/,
  });
  await expect(codexEngine).toBeVisible();
  await expect(nativeEngine).toHaveAttribute("aria-checked", "true");
  await expect(engines).not.toContainText("默认");
  await expect(engines.locator('[data-logo-background="yomni"]')).toHaveCount(
    1,
  );
  const codexIcon = "img.yomni-model-brand-icon";
  await expect(codexEngine.locator(codexIcon)).toBeVisible();
  const codexIconSource = await codexEngine
    .locator(codexIcon)
    .getAttribute("src");
  assert.ok(codexIconSource);
  await capture("engine-menu-dark");
  await codexEngine.click();
  await expect(engines).toBeHidden();
  await expect(engineTrigger).toContainText("Codex");
  await expect(engineTrigger.locator(codexIcon)).toHaveAttribute(
    "src",
    codexIconSource,
  );
  await engineTrigger.click();
  await expect(codexEngine).toHaveAttribute("aria-checked", "true");
  await expect(nativeEngine).toHaveAttribute("aria-checked", "false");
  await nativeEngine.click();
  await expect(engineTrigger).toContainText("Yomni");
  await expect(
    engineTrigger.locator('[data-logo-background="yomni"]'),
  ).toHaveCount(1);
  await expect(compact).not.toContainText("OpenAI · 向量");
  await expect(compact).not.toContainText("Search embedding");
  const sources = compact.getByRole("toolbar", { name: "模型来源" });
  const allSources = sources.getByRole("button", { name: "全部来源" });
  const ollamaSource = sources.getByRole("button", {
    name: "Ollama",
    exact: true,
  });
  const routes = compact.locator(".picker-model");
  await ollamaSource.click();
  await expect(ollamaSource).toHaveAttribute("aria-pressed", "true");
  await expect(routes).toHaveCount(2);
  await query.fill("deepseek-reasoner");
  await expect(routes).toHaveCount(1);
  await expect(allSources).toHaveAttribute("aria-pressed", "true");
  await query.press("Escape");
  await expect(ollamaSource).toHaveAttribute("aria-pressed", "true");
  await expect(routes).toHaveCount(2);
  await query.fill("qwen3:32b");
  await expect(routes).toHaveCount(2);
  const teamRoute = compact
    .getByRole("region", { name: "团队 API", exact: true })
    .getByRole("button", { name: /qwen3:32b/ });
  const localRoute = compact
    .getByRole("region", { name: "Ollama", exact: true })
    .getByRole("button", { name: /qwen3:32b/ });
  await teamRoute.click();
  await expect(teamRoute).toHaveAttribute("aria-pressed", "true");
  await expect(localRoute).toHaveAttribute("aria-pressed", "false");
  await expect(trigger).toContainText("qwen3:32b");
  await localRoute.press("Enter");
  await expect(localRoute).toHaveAttribute("aria-pressed", "true");
  await call("appearance", "setMode", { mode: "light" });
  await capture("same-model-two-sources", compact);
  await query.fill("no-such-model");
  await expect(routes).toHaveCount(0);
  await query.press("Escape");
  await expect(query).toHaveValue("");
  await query.fill("deepseek-reasoner");
  await query.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(trigger).toContainText("deepseek-reasoner");
  await expect(compact).toBeVisible();
  await query.fill("");
  await query.press("Escape");
  await expect(compact).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await capture("model-picker-light", compact);
  await page.keyboard.press("Escape");
  report.checks.push(
    "Composer searches on open, switches the same model between distinct sources, persists a real runtime choice, supports keyboard and restores focus",
  );
  await resizeNativeWorkbench(app, page, 1320, 900);
  await call("appearance", "setMode", { mode: "dark" });
  await page.evaluate(() => {
    localStorage.setItem("yomni.locale", "en");
    localStorage.setItem("yomni.settingsPresentation", "modal");
  });
  await page.reload();
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  const compactNavigation = page
    .locator(".yomni-settings-compact-navigation")
    .getByRole("combobox");
  const modelsPage = page
    .locator(".settings-nav")
    .getByRole("button", { name: "Models & accounts", exact: true });
  await expect(
    compactNavigation.or(modelsPage).filter({ visible: true }),
  ).toBeVisible();
  if (await compactNavigation.isVisible()) {
    await compactNavigation.click();
    await page
      .getByRole("option", { name: "Models & accounts", exact: true })
      .click();
  } else {
    await modelsPage.click();
  }
  await pickProvider(/DeepSeek/);
  await revealFilters();
  await expect(
    page
      .locator(".connection-filters")
      .getByRole("tab", { name: "Embedding", exact: true }),
  ).toBeVisible();
  await page
    .locator(".connection-switcher .yomni-tabs-underline")
    .getByRole("tab", { name: /DeepSeek/ })
    .click();
  await expect(page.locator(".model-overview-identity")).toContainText(
    "DeepSeek",
  );
  await capture(
    "connections-english-dark",
    page.locator(".model-connections-v2 > .yomni-settings-page"),
  );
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
      .getByRole("button", { name: "模型与账户", exact: true })
      .click();
    await pickProvider(/Codex CLI/);

    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) =>
          item.webContents.getURL().startsWith("yomni-application:") &&
          new URL(item.webContents.getURL()).pathname.endsWith("/index.html"),
      );
      window?.setTitle("Yomni · 模型连接预览");
      window?.show();
      window?.focus();
    });
    if (process.env.YOMNI_PREVIEW_MAXIMIZED === "1") {
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()
          .find(
            (window) =>
              window.webContents.getURL().startsWith("yomni-application:") &&
              new URL(window.webContents.getURL()).pathname.endsWith(
                "/index.html",
              ),
          )
          ?.maximize();
      });
      await expectNativeWorkbenchViewport(app, page);
    }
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
