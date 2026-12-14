import { _electron as electron, expect } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { localAuthFixture } from "./local-auth-fixture.mjs";
import {
  workbenchPage,
  prepareAccount,
  nativeContributionCall,
} from "./native-services.mjs";
import {
  resizeNativeWorkbench,
  expectNativeWorkbenchViewport,
} from "./native-window.mjs";

// Exercise real contributions and public popups using an isolated local account.
const root = resolve(fileURLToPath(new URL("../../../..", import.meta.url)));
const host = join(root, "apps/desktop");
const output = join(
  host,
  "artifacts/desktop",
  `settings-framework-${Date.now()}`,
);
const profile = join(output, "profile");
await mkdir(profile, { recursive: true });
const auth = await localAuthFixture();
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].config = auth.config;
const configFile = join(output, "fixture.yml");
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
  "YOMNI_DEV_BRIDGE_DIR",
])
  delete env[key];
const report = { output, screenshots: [], checks: [], errors: [] };
let app, page;
const check = (name) => {
  report.checks.push(name);
  console.log(`PASS ${name}`);
};
async function capture(name) {
  await page.mouse.move(1, 1);
  await page.waitForTimeout(600);
  const path = join(output, `${name}.png`);
  await page.screenshot({ path, animations: "disabled" });
  const measurements = await page
    .locator(".settings-content")
    .evaluate((el) => {
      const visible = (node) =>
        node.getBoundingClientRect().width &&
        node.getBoundingClientRect().height;
      const all = (root) =>
        [...root.querySelectorAll("*")].flatMap((node) => [
          node,
          ...(node.shadowRoot ? all(node.shadowRoot) : []),
        ]);
      const nodes = all(el);
      const column = nodes.find(
        (node) => node.matches(".yomni-settings-page") && visible(node),
      );
      const columnStyle = column && getComputedStyle(column);
      const header = nodes.find(
        (node) => node.matches(".plugin-settings-header") && visible(node),
      );
      return {
        viewport: [innerWidth, innerHeight],
        column: columnStyle && {
          width: Number.parseFloat(columnStyle.width),
          collection: column.matches(".yomni-workbench-collection"),
          connections: !!column.closest(".model-overview-page"),
          leftInset: Number.parseFloat(columnStyle.paddingInlineStart),
          rightInset: Number.parseFloat(columnStyle.paddingInlineEnd),
        },
        pluginHeaderAlignment: header &&
          column && {
            left:
              header.getBoundingClientRect().left -
              column.getBoundingClientRect().left,
            right:
              header.getBoundingClientRect().right -
              column.getBoundingClientRect().right,
          },
        headings: nodes
          .filter((node) => node.tagName === "H1" && visible(node))
          .map((node) => ({
            text: node.textContent,
            font: getComputedStyle(node).fontSize,
            x: node.getBoundingClientRect().x,
          })),
        overflow: nodes
          .filter(
            (node) =>
              visible(node) &&
              node.matches(
                ".yomni-settings-page,.yomni-settings-split-layout,.yomni-settings-split-detail,.model-connection-detail,.connector-custom-form",
              ) &&
              node.scrollWidth > node.clientWidth + 1,
          )
          .map((node) => node.className),
      };
    });
  expect(measurements.overflow, name).toEqual([]);
  const inset =
    measurements.viewport[0] <= 880
      ? 20
      : Math.min(72, Math.max(24, measurements.viewport[0] * 0.04));
  expect(measurements.column.leftInset, name).toBeCloseTo(inset, 1);
  expect(measurements.column.rightInset, name).toBeCloseTo(inset, 1);
  if (measurements.pluginHeaderAlignment) {
    expect(
      Math.abs(measurements.pluginHeaderAlignment.left),
      name,
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(measurements.pluginHeaderAlignment.right),
      name,
    ).toBeLessThanOrEqual(1);
  }
  expect(
    measurements.headings.every(
      (h) => h.font === (measurements.viewport[0] <= 880 ? "22px" : "25px"),
    ),
    name,
  ).toBe(true);
  report.screenshots.push({ name, path, ...measurements });
  await writeFile(join(output, "report.json"), JSON.stringify(report, null, 2));
}
async function select(label) {
  const compact = page.locator(".yomni-settings-compact-navigation");
  if (await compact.isVisible()) {
    await compact.getByRole("combobox").click();
    await page.getByRole("option", { name: label, exact: true }).click();
  } else
    await page
      .locator(".settings-nav")
      .getByRole("button", { name: label, exact: true })
      .click();
  await page.waitForTimeout(450);
}
async function open(presentation) {
  await page.evaluate(
    (value) => localStorage.setItem("yomni.settingsPresentation", value),
    presentation,
  );
  await page.reload();
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  await expect(page.locator(".desktop-settings-ui").first()).toBeVisible({
    timeout: 30000,
  });
  await page.waitForTimeout(800);
}
try {
  app = await electron.launch({
    args: [join(host, "tests/desktop/bootstrap.mjs")],
    cwd: host,
    env,
    timeout: 60000,
  });
  page = await workbenchPage(app);
  page.on("pageerror", (error) => report.errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") console.error(message.text());
  });
  await prepareAccount(page, auth.credentials);
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await page.reload();
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  const call = (alias, method, input = {}) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  for (const [name, providerId, models, purpose] of [
    [
      "DeepSeek · 工作",
      "deepseek",
      ["deepseek-chat", "deepseek-reasoner"],
      "chat",
    ],
    ["OpenAI", "openai", ["gpt-5.1", "gpt-5-mini"], "chat"],
    ["知识库向量", "openai", ["text-embedding-3-small"], "embedding"],
  ])
    await call("modelOperations", "save", {
      name,
      providerId,
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:1/v1",
      models,
      defaultModel: models[0],
      purpose,
    });
  await resizeNativeWorkbench(app, page, 1320, 900);
  await open("page");
  await expect(page.locator(".activity-bar:visible")).toHaveCount(0);
  expect((await page.locator(".studio-crumb").boundingBox()).y).toBe(0);
  await expect(page.locator(".studio-projects button")).toHaveCount(2);
  await page.locator(".studio-return").click();
  await expect(page.locator(".settings-nav")).toHaveCount(0);
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  await expect(page.locator(".settings-nav")).toBeVisible();
  expect((await page.locator(".settings-nav").boundingBox()).x).toBe(0);
  for (const label of [
    "常规",
    "外观与动效",
    "网络",
    "模型与账户",
    "执行引擎",
    "连接器",
    "插件",
  ]) {
    await select(label);
    await capture(`page-light-${label}`);
  }

  const settings = report.screenshots.filter(
    ({ column, name }) => name !== "page-light-插件",
  );
  expect(
    report.screenshots.find(({ name }) => name === "page-light-插件").column
      .width,
  ).toEqual(
    report.screenshots.find(({ name }) => name === "page-light-连接器").column
      .width,
  );
  const origins = settings.map((s) => s.headings[0]?.x);
  expect(Math.max(...origins) - Math.min(...origins)).toBeLessThanOrEqual(1);
  for (const { column } of settings)
    expect(column.width - column.leftInset - column.rightInset).toBeCloseTo(
      settings[0].column.width -
        settings[0].column.leftInset -
        settings[0].column.rightInset,
      0,
    );
  check(
    "Settings and models share an aligned content column without the workspace activity bar",
  );
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await select("外观与动效");
  const motion = page.locator(".theme-motion-panel");
  const waves = motion.getByRole("switch", { name: "持续流动" });
  const reduce = motion.getByRole("switch", { name: "减少动态效果" });
  await waves.click();
  await expect(waves).not.toBeChecked();
  await select("常规");
  await select("外观与动效");
  await expect(waves).not.toBeChecked();
  await waves.click();
  await expect(waves).toBeChecked();
  await reduce.click();
  await expect(waves).toBeDisabled();
  await expect(motion.getByRole("button", { name: /切换至/ })).toBeDisabled();
  await reduce.click();
  await expect(waves).toBeEnabled();
  check(
    "Motion preferences persist across pages and reduced motion disables both effects",
  );
  await select("插件");
  await page.evaluate(() => {
    const container = document.querySelector(".settings-content");
    window.settingsAnimations = [];
    container.addEventListener("animationstart", (event) => {
      if (event.animationName.startsWith("yomni-settings-"))
        window.settingsAnimations.push(event.animationName);
    });
  });
  await select("模型与账户");
  await expect(page.locator(".yomni-settings-split-back")).toBeHidden();
  await expect
    .poll(() => page.evaluate(() => window.settingsAnimations))
    .toEqual(
      expect.arrayContaining(["yomni-settings-enter", "yomni-settings-reveal"]),
    );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => {
    window.settingsAnimations = [];
  });
  await select("执行引擎");
  await select("模型与账户");
  await expect(page.locator(".model-connection-detail")).toBeVisible();
  expect(await page.evaluate(() => window.settingsAnimations)).toEqual([]);
  await page.emulateMedia({ reducedMotion: null });
  check("Page and detail transitions run normally and respect reduced motion");

  await select("网络");
  await page.getByRole("combobox", { name: "代理模式", exact: true }).click();
  await capture("page-network-select");
  await page.getByRole("option", { name: "自定义代理", exact: true }).click();
  await page
    .getByRole("textbox", { name: "代理地址", exact: true })
    .fill("http://127.0.0.1:7890");
  await capture("page-network-edit");
  await select("常规");
  await expect(
    page.getByRole("dialog", { name: "放弃未保存的修改？" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("textbox", { name: "代理地址", exact: true }),
  ).toHaveValue("http://127.0.0.1:7890");
  await select("常规");
  await page.getByRole("button", { name: "放弃修改", exact: true }).click();
  await select("网络");
  await expect(
    page.getByRole("combobox", { name: "代理模式", exact: true }),
  ).toContainText("系统");
  check(
    "Switching pages protects unsaved network settings; Escape keeps the draft",
  );
  await page.getByRole("combobox", { name: "代理模式", exact: true }).click();
  await page
    .getByRole("option", { name: "直连（不使用代理）", exact: true })
    .click();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "保存", exact: true }),
  ).toHaveCount(0);
  await select("常规");
  await select("网络");
  await expect(
    page.getByRole("combobox", { name: "代理模式", exact: true }),
  ).toContainText("直连");
  await page.getByRole("combobox", { name: "代理模式", exact: true }).click();
  await page.getByRole("option", { name: "使用系统代理", exact: true }).click();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "保存", exact: true }),
  ).toHaveCount(0);
  check(
    "Network changes save and persist through the declared network service",
  );

  await select("模型与账户");
  const modelToggle = page.getByRole("switch", {
    name: "deepseek-chat",
    exact: true,
  });
  await expect(modelToggle).toBeChecked();
  await modelToggle.click();
  await expect(
    page
      .locator(".model-connection-detail")
      .getByRole("button", { name: "保存服务", exact: true }),
  ).toBeVisible();
  await select("常规");
  await expect(
    page.getByRole("dialog", { name: "放弃未保存的修改？" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "放弃修改", exact: true }).click();
  await select("模型与账户");
  await expect(modelToggle).toBeChecked();
  check(
    "Model drafts use the same page navigation guard and discard restores their state",
  );

  await select("连接器");
  await page
    .getByRole("button", { name: "添加自定义连接器", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "服务名称", exact: true })
    .fill("草稿连接");
  await capture("page-connector-editor");
  await page.getByRole("button", { name: "返回连接器", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "放弃未保存的修改？" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "放弃修改", exact: true }).click();
  check("Connector editor uses the shared leave guard");

  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find(
        (w) =>
          w.webContents.getURL().startsWith("yomni-application:") &&
          new URL(w.webContents.getURL()).pathname.endsWith("/index.html"),
      )
      ?.maximize(),
  );
  await expectNativeWorkbenchViewport(app, page);
  for (const label of ["常规", "模型与账户", "连接器"]) {
    await select(label);
    await capture(`page-4k-${label}`);
  }

  await resizeNativeWorkbench(app, page, 1320, 900);
  await open("modal");
  await expect(page.locator(".settings-dialog")).toBeVisible();
  expect(
    await page.locator(".settings-dialog .yomni-dialog-close").count(),
  ).toBe(1);
  for (const label of ["常规", "网络", "模型与账户", "连接器"]) {
    await select(label);
    await capture(`modal-light-${label}`);
  }
  await select("模型与账户");
  await page.getByRole("button", { name: "连接操作", exact: true }).click();
  await capture("modal-model-menu");
  await page.keyboard.press("Escape");
  await expect(page.locator(".settings-dialog")).toBeVisible();
  await page.getByRole("button", { name: "新增供应商", exact: true }).click();
  await capture("modal-provider-directory");
  await page.keyboard.press("Escape");
  await expect(page.locator(".settings-dialog")).toBeVisible();
  check(
    "Model menus and nested provider dialogs stay above the settings modal",
  );
  await select("网络");
  await page.getByRole("combobox", { name: "代理模式", exact: true }).click();
  await page.getByRole("option", { name: "自定义代理", exact: true }).click();
  await page
    .locator(".settings-dialog > .yomni-dialog-header .yomni-dialog-close")
    .click();
  await expect(
    page.getByRole("dialog", { name: "放弃未保存的修改？" }),
  ).toBeVisible();
  await capture("modal-unsaved-confirmation");
  await page.getByRole("button", { name: "继续编辑", exact: true }).click();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  check("Settings modal has one close button and protects an unsaved draft");

  await call("appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 920, 760);
  for (const label of [
    "常规",
    "外观与动效",
    "网络",
    "模型与账户",
    "连接器",
    "插件",
  ]) {
    await select(label);
    await capture(`modal-dark-narrow-${label}`);
  }
  await select("模型与账户");
  await page
    .locator(".connection-switcher")
    .getByRole("tab", { name: /DeepSeek/ })
    .first()
    .click();
  await expect(page.locator(".model-overview-identity")).toContainText(
    "DeepSeek",
  );
  await capture("modal-dark-narrow-provider");
  await page
    .locator(".connection-switcher")
    .getByRole("tab", { name: /ONNX/ })
    .click();
  await expect(page.locator(".local-embedding-models")).toBeVisible();
  await expect(page.locator(".connection-switcher")).toBeVisible();
  check(
    "Narrow model settings keep the switcher visible while changing connections",
  );

  await resizeNativeWorkbench(app, page, 680, 720);
  await expect(
    page.locator(".yomni-settings-compact-navigation"),
  ).toBeVisible();
  await expect(page.locator(".settings-nav")).toBeHidden();
  for (const label of ["常规", "网络", "模型与账户", "连接器"]) {
    await select(label);
    await capture(`modal-small-${label}`);
  }
  await page
    .locator(".yomni-settings-compact-navigation")
    .getByRole("combobox")
    .click();
  await capture("modal-small-navigation");
  await page.keyboard.press("Escape");
  await expect(page.locator(".settings-dialog")).toBeVisible();
  check(
    "Small dialog replaces its sidebar with container-sized navigation; Escape closes its popup first",
  );

  await resizeNativeWorkbench(app, page, 920, 760);
  await open("page");
  for (const label of ["常规", "网络", "模型与账户", "连接器"]) {
    await select(label);
    await capture(`page-dark-narrow-${label}`);
  }
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await open("modal");
  await select("Network");
  await capture("modal-english-network");
  check("English page copy and shared popup labels follow the selected locale");
  expect(report.errors).toEqual([]);
} catch (error) {
  report.failure = String(error.stack || error);
  if (page) {
    await page
      .screenshot({ path: join(output, "failure.png") })
      .catch(() => {});
    report.failureText = await page
      .locator("body")
      .innerText()
      .catch(() => "");
  }
  console.error(report.failure);
  process.exitCode = 1;
} finally {
  await writeFile(join(output, "report.json"), JSON.stringify(report, null, 2));
  console.log(
    "SETTINGS_FRAMEWORK_RESULT",
    JSON.stringify({
      output,
      checks: report.checks,
      screenshots: report.screenshots.length,
      errors: report.errors,
      failure: report.failure,
    }),
  );
  if (app) await app.close();
  await auth.close();
}
