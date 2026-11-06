import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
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
const plugins = await prepareBundledPlugins();
const env = {
  ...process.env,
  PAL_DATA_DIR: profile,
  PAL_TEST_DATA: profile,
  PAL_PLUGINS_DIR: plugins,
  PAL_TRUSTED_CORE_PLUGINS_DIR: plugins,
  PAL_DEFAULT_CONFIG: join(host, "config/default.yml"),
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
const result = { artifacts, passed: false, cases: [], pageErrors: [] };
const logs = [];
let app, page;
const call = (alias, method, input = {}) =>
  nativeContributionCall(
    page,
    ["pal.app-shell.workspace"],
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
  await prepareAccount(page);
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
    .locator(".mu-extension-catalog-item")
    .filter({ has: page.getByText(name, { exact: true }) });
async function capture(name) {
  await page.mouse.move(700, 70);
  await page.waitForTimeout(650);
  await page.screenshot({ path: join(artifacts, `${name}.png`) });
}
const catalog = () => call("pluginCatalog", "list");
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
  const window = await app.browserWindow(page);
  await window.evaluate((window) => window.setSize(1280, 900));
  await page.locator('[data-workbench-id="plugins"]').click();
  await expect(page.getByRole("tab", { name: /^插件包/ })).toBeVisible();
  await expect(card("开发工具包")).toBeVisible();
  await expect(page.locator(".mu-extension-catalog-item")).toHaveCount(1);
  await capture("bundles-initial");
  for (const dark of [false, true]) {
    await theme(dark);
    for (const width of [1280, 900]) {
      await window.evaluate(
        (window, width) => window.setSize(width, 850),
        width,
      );
      const prefix = `${dark ? "dark" : "light"}-${width}`;
      await card("开发工具包").getByText("开发工具包", { exact: true }).click();
      const rootSwitch = page
        .locator(".mu-extension-identity-actions")
        .getByRole("switch");
      await expect(
        page.locator(".extension-list .mu-extension-catalog-item"),
      ).toHaveCount(7);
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
        state.plugins.find((item) => item.manifest.id === "pal.git").enabled,
        false,
      );
      await page.locator(".mu-extension-back").click();
      await expect(card("开发工具包")).toContainText("部分启用");
      await capture(`${prefix}-partial`);
      await card("开发工具包").getByText("开发工具包", { exact: true }).click();
      await rootSwitch.click();
      await expect(card("变更审查").getByRole("switch")).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await card("变更审查").getByText("变更审查", { exact: true }).click();
      await expect(page.locator(".mu-extension-identity-copy h1")).toHaveText(
        "变更审查",
      );
      await page.locator(".mu-extension-back").click();
      await expect(page.locator(".mu-extension-identity-copy h1")).toHaveText(
        "开发工具包",
      );
      await page.locator(".mu-extension-back").click();
      await expect(card("开发工具包")).toBeVisible();
      await page.getByRole("button", { name: /^独立插件/ }).click();
      const memberIds = new Set(
        state.plugins
          .find((item) => item.manifest.bundle)
          .manifest.bundle.members.map((item) => item.id),
      );
      const individual = state.plugins.filter(
        (item) =>
          !item.manifest.bundle &&
          item.manifest.kind !== "skill" &&
          !memberIds.has(item.manifest.id) &&
          !(item.origin === "bundled" && item.removable === false),
      );
      await expect(page.locator(".mu-extension-catalog-item")).toHaveCount(
        1 + individual.length,
      );
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      await capture(`${prefix}-individual`);
      await page.getByRole("button", { name: /^独立插件/ }).click();
      result.cases.push({
        dark,
        width,
        memberCount: 7,
        partial: true,
        memberBack: true,
      });
    }
  }
  // The global package and each member still use the ordinary management transport.
  await card("开发工具包").getByText("开发工具包", { exact: true }).click();
  await page
    .locator(".mu-extension-identity-actions")
    .getByRole("switch")
    .click();
  await expect
    .poll(
      async () =>
        (await catalog()).plugins.find((item) => item.manifest.id === "pal.git")
          .enabled,
    )
    .toBe(false);
  await capture("bundle-stopped-shared-members-retained");
  await page
    .locator(".mu-extension-identity-actions")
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
  await page.locator(".mu-extension-back").click();
  await page.getByRole("button", { name: "账户菜单", exact: true }).click();
  await page.getByRole("menuitem", { name: "外观", exact: true }).hover();
  await page.getByRole("menuitem", { name: "语言", exact: true }).hover();
  await page.getByRole("menuitem", { name: "English", exact: true }).click();
  await page.mouse.click(700, 70);
  await page.locator('[data-workbench-id="plugins"]').click();
  await expect(page.getByRole("tab", { name: /^Bundles/ })).toBeVisible();
  await expect(card("Development tools")).toBeVisible();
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
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  await writeFile(join(artifacts, "native.log"), logs.join(""));
  console.log(JSON.stringify(result, null, 2));
}
