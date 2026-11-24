import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { localAuthFixture } from "./local-auth-fixture.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import {
  nativeContributionCall,
  prepareAccount,
  workbenchPage,
} from "./native-services.mjs";

const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
process.chdir(host);
const artifacts = join(
  host,
  "artifacts/desktop",
  `plugin-bundles-${Date.now()}`,
);
const profile = join(artifacts, "profile");
await mkdir(profile, { recursive: true });
const auth = await localAuthFixture();
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].config = auth.config;
const configFile = join(artifacts, "default.yml");
await writeFile(configFile, stringify(config));
const plugins = await prepareBundledPlugins();
const env = {
  ...process.env,
  YOMNI_DATA_DIR: profile,
  YOMNI_TEST_DATA: profile,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  YOMNI_DEFAULT_CONFIG: configFile,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
const result = { artifacts, passed: false, cases: [], pageErrors: [] };
const logs = [];
let app, page;
const call = (alias, method, input = {}) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
async function launch() {
  app = await electron.launch({
    args: [join(host, "tests/desktop/bootstrap.mjs")],
    cwd: host,
    env,
  });
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on("data", (chunk) => logs.push(String(chunk)));
  app.on("window", (target) =>
    target.on("pageerror", (error) => result.pageErrors.push(error.message)),
  );
  page = await workbenchPage(app);
  page.setDefaultTimeout(20000);
  await prepareAccount(page, auth.credentials);
  await expect(page.locator(".application-layout")).toBeVisible();
}
async function quit() {
  const closed = app.waitForEvent("close", { timeout: 10000 });
  void call("application", "quit").catch(() => {});
  await closed.catch(() => app.process().kill());
  app = undefined;
}
const card = (name) =>
  page
    .locator(".yomni-extension-catalog-item")
    .filter({ has: page.getByText(name, { exact: true }) });
async function capture(name) {
  await page.mouse.move(700, 70);
  await page.waitForTimeout(650);
  await page.screenshot({ path: join(artifacts, `${name}.png`) });
}
const catalog = () => call("pluginCatalog", "list");
const bundleGroups = [
  ["开发工具包", "Development tools", 8],
  ["浏览与电脑操作", "Web and computer tools", 3],
  ["知识与记忆", "Knowledge and memory", 3],
  ["智能体与伙伴", "Agents and companions", 6],
  ["模型与连接", "Models and connections", 8],
  ["自动化与消息", "Automation and messaging", 6],
  ["创作与个性化", "Creation and personalization", 4],
  ["系统组件", "System components", 39],
];
const memberIds = (state) =>
  new Set(
    state.plugins.flatMap(
      (item) => item.manifest.bundle?.members.map((member) => member.id) ?? [],
    ),
  );
async function checkPluginTab(english = false) {
  const state = await catalog();
  const members = memberIds(state);
  const standalone = state.plugins.filter(
    (item) =>
      item.manifest.kind !== "skill" &&
      (item.manifest.bundle || !members.has(item.manifest.id)),
  );
  const tab = page.getByRole("tab", {
    name: english ? /^Plugins \d/ : /^插件 \d/,
  });
  await expect(
    page.locator('.extension-collection-toolbar [role="tab"]'),
  ).toHaveCount(2);
  await expect(
    page.getByRole("tab", {
      name: english ? /^All |^Bundles/ : /^全部|^插件包/,
    }),
  ).toHaveCount(0);
  await expect(tab).toContainText(String(standalone.length));
  await tab.click();
  await expect(page.locator(".yomni-extension-catalog-item")).toHaveCount(
    standalone.length,
  );
  if (!result.standaloneScreenshot) {
    await capture("plugins-tab");
    result.standaloneScreenshot = true;
  }
  const search = page.getByRole("textbox");
  await search.fill("yomni.git");
  await expect(page.locator(".yomni-extension-catalog-item")).toHaveCount(1);
  await expect(
    card(english ? "Development tools" : "开发工具包"),
  ).toBeVisible();
  await expect(card(english ? "Change Review" : "变更审查")).toHaveCount(0);
  await search.fill("yomni.native-storage");
  await expect(page.locator(".yomni-extension-catalog-item")).toHaveCount(1);
  await expect(card(english ? "System components" : "系统组件")).toBeVisible();
  await search.fill("no-matching-extension");
  await expect(page.locator(".yomni-extension-catalog-item")).toHaveCount(0);
  await search.fill("");
  await page.getByRole("tab", { name: english ? /^Skills/ : /^技能/ }).click();
  await expect(page.locator(".yomni-extension-catalog-item")).toHaveCount(
    state.plugins.filter((item) => item.manifest.kind === "skill").length,
  );
  await tab.click();
  await expect(page.locator(".yomni-extension-catalog-item")).toHaveCount(
    standalone.length,
  );
  return standalone.length;
}
async function theme(dark) {
  await page.getByRole("button", { name: "账户菜单", exact: true }).click();
  await page.getByRole("menuitem", { name: "外观", exact: true }).hover();
  await page.getByRole("menuitem", { name: "明暗模式", exact: true }).hover();
  await page
    .getByRole("menuitem", { name: dark ? "深色" : "浅色", exact: true })
    .click();
  await page.mouse.click(700, 70);
  await expect(
    page.getByRole("menuitem", { name: "外观", exact: true }),
  ).toHaveCount(0);
}
try {
  await launch();
  await resizeNativeWorkbench(app, page, 1280, 900);
  await page.locator('[data-workbench-id="plugins"]').click();
  await expect(page.getByRole("tab", { name: /^插件 \d/ })).toBeVisible();
  await expect(card("开发工具包")).toBeVisible();
  await expect(page.locator(".yomni-extension-catalog-item")).toHaveCount(8);
  const initial = await catalog();
  assert.equal(memberIds(initial).size, 77);
  const system = initial.plugins.find(
    (item) => item.manifest.id === "yomni.system-components",
  );
  assert.equal(system.manifest.bundle.members.length, 39);
  assert.ok(
    system.manifest.bundle.members.every((member) =>
      initial.plugins.some(
        (item) =>
          item.manifest.id === member.id &&
          item.manifest.version === member.version,
      ),
    ),
  );
  assert.equal(
    initial.plugins.filter(
      (item) =>
        item.origin === "bundled" &&
        !item.manifest.bundle &&
        item.manifest.kind !== "skill" &&
        !memberIds(initial).has(item.manifest.id),
    ).length,
    0,
  );
  assert.equal(
    initial.plugins.find((item) => item.manifest.id === "yomni.computer-use")
      .enabled,
    false,
  );
  result.preservedDisabledMember = true;
  await capture("bundles-initial");
  for (const dark of [false, true]) {
    await theme(dark);
    for (const width of [1280, 760]) {
      await resizeNativeWorkbench(app, page, width, 850);
      const prefix = `${dark ? "dark" : "light"}-${width}`;
      const standaloneCount = await checkPluginTab();
      await capture(`${prefix}-overview`);
      if (width === 1280) {
        await page
          .getByRole("button", { name: "添加", exact: true })
          .press("Enter");
        await expect(page.getByRole("menu")).toBeVisible();
        await capture(`${prefix}-add-menu`);
        await page.keyboard.press("Escape");
        await expect(page.getByRole("menu")).toHaveCount(0);
      }
      await card("开发工具包").getByText("开发工具包", { exact: true }).click();
      const rootSwitch = page
        .locator(".yomni-extension-identity-actions")
        .getByRole("switch");
      await expect(
        page.locator(".extension-list .yomni-extension-catalog-item"),
      ).toHaveCount(8);
      if ((await rootSwitch.getAttribute("aria-checked")) !== "true")
        await rootSwitch.click();
      await expect(rootSwitch).toHaveAttribute("aria-checked", "true");
      await capture(`${prefix}-members`);
      const git = card("变更审查");
      await git.getByRole("switch").click();
      await expect(git.getByRole("switch")).toHaveAttribute(
        "aria-checked",
        "false",
      );
      const state = await catalog();
      assert.equal(
        state.plugins.find((item) => item.manifest.id === "yomni.git").enabled,
        false,
      );
      await page.locator(".yomni-extension-back").click();
      await expect(card("开发工具包")).toContainText("部分启用");
      await capture(`${prefix}-partial`);
      await card("开发工具包").getByText("开发工具包", { exact: true }).click();
      await rootSwitch.click();
      await expect(card("变更审查").getByRole("switch")).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await card("变更审查").getByText("变更审查", { exact: true }).click();
      await expect(
        page.locator(".yomni-extension-identity-copy h1"),
      ).toHaveText("变更审查");
      await page.locator(".yomni-extension-back").click();
      await expect(
        page.locator(".yomni-extension-identity-copy h1"),
      ).toHaveText("开发工具包");
      await page.locator(".yomni-extension-back").click();
      await expect(card("开发工具包")).toBeVisible();
      await expect(page.locator(".yomni-extension-catalog-item")).toHaveCount(
        standaloneCount,
      );
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      await card("系统组件").getByText("系统组件", { exact: true }).click();
      await expect(
        page.locator(".extension-list .yomni-extension-catalog-item"),
      ).toHaveCount(39);
      await page
        .locator(".yomni-extension-identity-copy h1")
        .scrollIntoViewIfNeeded();
      await capture(`${prefix}-system-components`);
      const component = page.locator(".yomni-extension-catalog-item").first();
      const componentName = await component.locator("strong").textContent();
      await component.press("Enter");
      await expect(
        page.locator(".yomni-extension-identity-copy h1"),
      ).toHaveText(componentName);
      await page.locator(".yomni-extension-back").click();
      await expect(
        page.locator(".yomni-extension-identity-copy h1"),
      ).toHaveText("系统组件");
      await page.locator(".yomni-extension-back").click();
      result.cases.push({
        dark,
        width,
        memberCount: 8,
        bundleCount: 8,
        standaloneCount,
        partial: true,
        memberBack: true,
      });
    }
  }
  for (const [name, , count] of bundleGroups.slice(1)) {
    await card(name).getByText(name, { exact: true }).click();
    await expect(page.locator(".yomni-extension-identity-copy h1")).toHaveText(
      name,
    );
    await expect(
      page.locator(".extension-list .yomni-extension-catalog-item"),
    ).toHaveCount(count);
    await capture(`detail-${count}-${name}`);
    await page.locator(".yomni-extension-back").click();
  }
  result.otherBundleDetails = 7;
  // The global package and each member still use the ordinary management transport.
  await card("开发工具包").getByText("开发工具包", { exact: true }).click();
  await page
    .locator(".yomni-extension-identity-actions")
    .getByRole("switch")
    .click();
  await expect
    .poll(
      async () =>
        (await catalog()).plugins.find(
          (item) => item.manifest.id === "yomni.git",
        ).enabled,
    )
    .toBe(false);
  await capture("bundle-stopped-shared-members-retained");
  await page
    .locator(".yomni-extension-identity-actions")
    .getByRole("switch")
    .click();
  await expect(card("变更审查").getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await card("变更审查").getByRole("switch").click();
  await expect(card("变更审查").getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "false",
  );
  await quit();
  await launch();
  await page.locator('[data-workbench-id="plugins"]').click();
  await expect(card("开发工具包")).toContainText("部分启用");
  await card("开发工具包").getByText("开发工具包", { exact: true }).click();
  await expect(card("变更审查").getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "false",
  );
  result.restartRestored = true;
  await page.locator(".yomni-extension-back").click();
  await checkPluginTab();
  assert.equal(
    (await catalog()).plugins.find(
      (item) => item.manifest.id === "yomni.computer-use",
    ).enabled,
    false,
  );
  await page.getByRole("button", { name: "账户菜单", exact: true }).click();
  await page.getByRole("menuitem", { name: "外观", exact: true }).hover();
  await page.getByRole("menuitem", { name: "语言", exact: true }).hover();
  await page.getByRole("menuitem", { name: "English", exact: true }).click();
  await page.mouse.click(700, 70);
  await page.locator('[data-workbench-id="plugins"]').click();
  await expect(page.getByRole("tab", { name: /^Plugins \d/ })).toBeVisible();
  await expect(card("Development tools")).toBeVisible();
  await checkPluginTab(true);
  for (const [, name] of bundleGroups) await expect(card(name)).toBeVisible();
  await capture("english-bundles");
  result.english = true;
  assert.deepEqual(result.pageErrors, []);
  result.passed = true;
} catch (error) {
  result.error = error.stack;
  if (page && !page.isClosed()) {
    result.ui = await page
      .locator("body")
      .ariaSnapshot()
      .catch(() => "");
    await capture("failure").catch(() => {});
  }
  process.exitCode = 1;
} finally {
  if (app) await quit().catch(() => {});
  await auth.close();
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  await writeFile(join(artifacts, "native.log"), logs.join(""));
  console.log(JSON.stringify(result, null, 2));
}
