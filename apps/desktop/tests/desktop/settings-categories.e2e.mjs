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
  `settings-categories-${Date.now()}`,
);
const profile = join(artifacts, "profile");
await mkdir(profile, { recursive: true });
const plugins = await prepareBundledPlugins();
const result = { artifacts, passed: false, cases: [], pageErrors: [] };
const logs = [];
let app, page;
const open = async () => {
  await page.mouse.click(650, 70);
  await page.keyboard.press("Control+,");
  await expect(
    page.getByRole("button", { name: "新建分类", exact: true }),
  ).toBeVisible();
};
const theme = async (dark) => {
  await page.getByRole("button", { name: "账户菜单", exact: true }).click();
  await page.getByRole("menuitem", { name: "外观", exact: true }).hover();
  await page.getByRole("menuitem", { name: "明暗模式", exact: true }).hover();
  await page
    .getByRole("menuitem", { name: dark ? "深色" : "浅色", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await page.mouse.click(650, 70);
  await expect(
    page.getByRole("menuitem", { name: "外观", exact: true }),
  ).toHaveCount(0);
};
const capture = async (name) => {
  await page.mouse.move(650, 75);
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(artifacts, `${name}.png`) });
};
try {
  const env = {
    ...process.env,
    YOMNI_DATA_DIR: profile,
    YOMNI_TEST_DATA: profile,
    YOMNI_PLUGINS_DIR: plugins,
    YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
    YOMNI_DEFAULT_CONFIG: join(host, "config/default.yml"),
    ELECTRON_RENDERER_URL: "",
  };
  delete env.ELECTRON_RUN_AS_NODE;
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
  const window = await app.browserWindow(page);
  await window.evaluate((window) => window.setSize(1280, 900));
  let categoryName = "通用设置";
  for (const mode of ["page", "modal"]) {
    if (mode === "modal") {
      await open();
      await page
        .getByRole("combobox", { name: "设置打开方式", exact: true })
        .click();
      await page.getByRole("option", { name: "弹窗", exact: true }).click();
      await page.getByRole("button", { name: "主页", exact: true }).click();
      await expect(page.locator(".settings-nav")).toHaveCount(0);
    }
    for (const dark of [false, true]) {
      await theme(dark);
      for (const width of [1280, 800]) {
        await window.evaluate(
          (window, width) => window.setSize(width, 800),
          width,
        );
        await open();
        const dialog = page.getByRole("dialog", { name: "设置", exact: true });
        await expect(dialog).toHaveCount(mode === "modal" ? 1 : 0);
        const prefix = `${mode}-${dark ? "dark" : "light"}-${width}`;
        const category = page.locator('[data-sidebar-group="application"]');
        await category.hover();
        await category
          .getByRole("button", {
            name: `分类操作: ${categoryName}`,
            exact: true,
          })
          .click();
        await expect(
          page.getByRole("menuitem", { name: "删除分类", exact: true }),
        ).toHaveCount(0);
        await page
          .getByRole("menuitem", { name: "重命名分类", exact: true })
          .click();
        const input = page.getByRole("textbox", {
          name: "分类名称",
          exact: true,
        });
        await expect(input).toBeFocused();
        await expect(input).toHaveValue(categoryName);
        await input.fill("常用设置");
        await capture(`${prefix}-rename`);
        await input.press("Enter");
        categoryName = "常用设置";
        await expect(
          category.getByText(categoryName, { exact: true }),
        ).toBeVisible();
        await page
          .getByRole("button", { name: "新建分类", exact: true })
          .click();
        await expect(input).toBeFocused();
        await expect(input).toBeInViewport();
        await input.fill("未保存分类");
        await input.press("Escape");
        await expect(input).toHaveCount(0);
        await expect(page.locator(".settings-nav")).toBeVisible();
        if (mode === "modal") await expect(dialog).toBeVisible();
        if (result.cases.length === 0) {
          await page
            .getByRole("button", { name: "新建分类", exact: true })
            .click();
          await input.fill("我的分类");
          await input.press("Enter");
        }
        await expect(
          page
            .locator('[data-sidebar-group^="custom:"]')
            .getByText("我的分类", { exact: true }),
        ).toBeVisible();
        const footer = await page.locator(".settings-nav").evaluate((nav) => {
          const bounds = nav.getBoundingClientRect();
          const footer = nav
            .querySelector(".settings-nav-footer")
            .getBoundingClientRect();
          const list = nav.querySelector(".yomni-animated-sidebar-content");
          const before = footer.bottom;
          list.scrollTop = list.scrollHeight;
          return {
            gap: bounds.bottom - footer.bottom,
            fixed:
              before ===
              nav.querySelector(".settings-nav-footer").getBoundingClientRect()
                .bottom,
            fits: nav.scrollWidth <= nav.clientWidth,
            listScrollable: list.scrollHeight > list.clientHeight,
          };
        });
        assert.ok(footer.gap >= -1 && footer.gap < 2, JSON.stringify(footer));
        assert.ok(footer.fixed && footer.fits);
        await capture(`${prefix}-footer`);
        await page
          .getByRole("button", { name: "整理设置", exact: true })
          .click();
        await expect(
          page.getByRole("menuitem", { name: "恢复默认布局", exact: true }),
        ).toBeInViewport();
        await capture(`${prefix}-layout-menu`);
        await page.keyboard.press("Escape");
        result.cases.push({ mode, dark, width, footer });
        if (mode === "modal")
          await dialog
            .getByRole("button", { name: "关闭", exact: true })
            .click();
        else
          await page.getByRole("button", { name: "主页", exact: true }).click();
        await expect(page.locator(".settings-nav")).toHaveCount(0);
      }
    }
  }
  const stopped = app.waitForEvent("close", { timeout: 10000 });
  await nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    "application",
    "quit",
  );
  await stopped;
  app = undefined;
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
  await expect(page.locator(".application-layout")).toBeVisible();
  await open();
  await expect(
    page
      .locator('[data-sidebar-group="application"]')
      .getByText("常用设置", { exact: true }),
  ).toBeVisible();
  result.restartRestored = true;
  await page.getByRole("button", { name: "整理设置", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "恢复默认布局", exact: true })
    .click();
  const reset = page.getByRole("dialog", { name: "恢复默认布局", exact: true });
  await reset
    .getByRole("button", { name: "恢复默认布局", exact: true })
    .click();
  await expect(
    page
      .locator('[data-sidebar-group="application"]')
      .locator(".yomni-animated-sidebar-group-label"),
  ).toHaveText("通用设置");
  await expect(page.locator('[data-sidebar-group^="custom:"]')).toHaveCount(0);
  await page
    .getByRole("dialog", { name: "设置", exact: true })
    .getByRole("button", { name: "关闭", exact: true })
    .click();
  assert.deepEqual(result.pageErrors, []);
  result.passed = true;
} catch (error) {
  result.error = error.stack;
  result.ui = await page
    ?.locator("body")
    .ariaSnapshot()
    .catch(() => "");
  if (page && !page.isClosed()) await capture("failure").catch(() => {});
  process.exitCode = 1;
} finally {
  if (app) {
    const closed = app.waitForEvent("close", { timeout: 10000 });
    void nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      "application",
      "quit",
    ).catch(() => {});
    await closed.catch(() => app.process().kill());
  }
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  await writeFile(join(artifacts, "native.log"), logs.join(""));
  console.log(JSON.stringify(result, null, 2));
}
