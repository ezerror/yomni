import { writePluginPackage } from "../../../../tools/test-plugin-package.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { accountPage, setupAdministrator } from "./account-pages.mjs";

const data = await mkdtemp(join(tmpdir(), "yomni-workbench-"));
const fixture = join(data, "plugins", "workbench");
await mkdir(join(fixture, "ui"), { recursive: true });
await writePluginPackage(join(fixture), {
  apiVersion: 1,
  id: "test.workbench",
  name: "Workbench fixture",
  version: "1.0.0",
  main: "index.cjs",
  permissions: [],
  declarations: {
    provides: {
      ui: [
        { id: "test.workbench.tasks", slot: "yomni.ui.workbench" },
        { id: "test.workbench.page", slot: "yomni.ui.workbench" },
      ],
    },
  },
  extensions: ["yomni.ui.workbench"],
  hostRenderers: { page: { root: "ui", entry: "index.js" } },
});
await writeFile(
  join(fixture, "index.cjs"),
  `exports.activate = async () => ({ ui: [
  { id: 'test.workbench.tasks', slot: 'yomni.ui.workbench', workbench: { title: '任务验收', icon: 'clock' }, requiredPermissions: [], render: async (_request, context) => ({ title: 'Tasks', children: [{ type: 'text', text: '项目工作台：' + context.projectId }] }) },
  { id: 'test.workbench.page', slot: 'yomni.ui.workbench', hostRenderer: 'page', workbench: { title: '自定义工作台', icon: 'calendar' }, requiredPermissions: [], render: async () => ({ title: 'Custom', children: [] }) }
] });`,
);
await writeFile(
  join(fixture, "ui", "index.js"),
  'const React=globalThis.__yomniTrustedRenderer.react;export default function Page(){return React.createElement("main",{className:"host-workbench-fixture"},"插件主界面")}',
);
const artifacts = resolve("artifacts/desktop/workbench");
await mkdir(artifacts, { recursive: true });
const app = await electron.launch({
  args: ["--disable-gpu", resolve("tests/desktop/bootstrap.mjs")],
  env: {
    ...process.env,
    YOMNI_TEST_DATA: data,
    YOMNI_PLUGINS_DIR: join(data, "plugins"),
    ELECTRON_RENDERER_URL: "",
  },
});
try {
  const page = await setupAdministrator(app, await accountPage(app), {
    username: "workbench-fixture",
    password: "Workbench-fixture-2026",
  });
  page.setDefaultTimeout(15000);
  await expect(page.locator(".workspace")).toBeVisible();
  assert.equal(
    await page
      .locator(".application-layout>.shell")
      .evaluate((node) => getComputedStyle(node).backgroundColor),
    "rgba(0, 0, 0, 0)",
  );
  const bar = page.getByRole("navigation", { name: "工作台导航" });
  await expect(
    bar.getByRole("button", { name: "主页", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  const composer = page.getByRole("textbox", { name: "消息", exact: true });
  await composer.fill("保留输入草稿");
  const before = await page.evaluate(
    async () => (await window.yomni.conversations.list("default")).length,
  );
  await expect(
    page.evaluate(() =>
      window.yomni.plugins.uiRequest({
        id: "missing.panel",
        projectId: "default",
        sessionId: "",
        locale: "zh",
      }),
    ),
  ).rejects.toThrow();
  await page.evaluate(async () => {
    const ticket = await window.yomni.plugins.prepareEnable(
      "test.workbench",
      true,
    );
    if (!ticket.ok) throw Error(JSON.stringify(ticket));
    const result = await window.yomni.plugins.setEnabled(
      "test.workbench",
      true,
      ticket.value.token,
    );
    if (!result.ok) throw Error(JSON.stringify(result));
  });
  await bar.getByRole("button", { name: "任务验收", exact: true }).click();
  await expect(
    page.getByText("项目工作台：default", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".yomni-chat-app-sidebar")).toBeHidden();
  await expect(page.locator(".workspace")).toBeHidden();
  assert.equal(
    await page.evaluate(
      async () => (await window.yomni.conversations.list("default")).length,
    ),
    before,
  );
  await bar.getByRole("button", { name: "主页", exact: true }).click();
  await expect(composer).toHaveValue("保留输入草稿");
  const layout = await page.evaluate(() => {
    const main = document
      .querySelector(".yomni-chat-app-main")
      .getBoundingClientRect();
    const workspace = document
      .querySelector(".workspace")
      .getBoundingClientRect();
    return {
      widthDelta: Math.abs(main.width - workspace.width),
      centerDelta: Math.abs(
        (main.left + main.right) / 2 - (workspace.left + workspace.right) / 2,
      ),
    };
  });
  assert.ok(
    layout.widthDelta < 2 && layout.centerDelta < 2,
    JSON.stringify(layout),
  );
  await expect(page.locator(".yomni-chat-app-sidebar")).toBeVisible();
  await page.getByRole("button", { name: "账户菜单", exact: true }).click();
  await page.getByRole("menuitem", { name: /^设置/ }).click();
  await expect(
    page.getByRole("complementary", { name: "设置分类" }),
  ).toBeVisible();
  await expect(page.locator(".yomni-chat-app-sidebar")).toBeHidden();
  await bar.getByRole("button", { name: "主页", exact: true }).click();
  await expect(composer).toHaveValue("保留输入草稿");
  await page.screenshot({ path: join(artifacts, "home.png") });
  await bar.getByRole("button", { name: "自定义工作台", exact: true }).click();
  await expect(
    page.locator("[data-host-plugin-panel] .host-workbench-fixture"),
  ).toBeVisible();
  assert.equal(
    await app.evaluate(
      ({ webContents }) =>
        webContents
          .getAllWebContents()
          .filter((item) => item.getURL().startsWith("yomni-plugin-ui:")).length,
    ),
    0,
  );
  await expect(page.locator(".plugin-frontend-error")).toHaveCount(0);
  const window = await app.browserWindow(page);
  const originalSize = await window.evaluate((window) =>
    window.getContentSize(),
  );
  for (const width of [1440, 2560, 640]) {
    await window.evaluate(
      (window, width) => window.setContentSize(width, 900),
      width,
    );
    await expect
      .poll(() =>
        page.locator("[data-host-plugin-panel]").evaluate((element) => {
          const actual = element.getBoundingClientRect();
          const available = element.parentElement.getBoundingClientRect();
          return (
            Math.abs(actual.left - available.left) +
            Math.abs(actual.right - available.right)
          );
        }),
      )
      .toBeLessThan(1);
  }
  await window.evaluate(
    (window, size) => window.setContentSize(...size),
    originalSize,
  );
  await page.screenshot({ path: join(artifacts, "custom.png") });
  await page.evaluate(() =>
    window.yomni.plugins.setEnabled("test.workbench", false),
  );
  await expect(page.locator(".workspace")).toBeVisible();
  await expect(composer).toHaveValue("保留输入草稿");
  await expect(
    bar.getByRole("button", { name: "自定义工作台", exact: true }),
  ).toHaveCount(0);
  await page.evaluate(() =>
    localStorage.setItem("yomni.theme", JSON.stringify({ mode: "dark" })),
  );
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  assert.equal(
    await page
      .locator(".application-layout>.shell")
      .evaluate((node) => getComputedStyle(node).backgroundColor),
    "rgba(0, 0, 0, 0)",
  );
  await expect(
    bar.getByRole("button", { name: "账户菜单", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^消息，/ })).toBeVisible();
  await page.screenshot({ path: join(artifacts, "home-dark.png") });
  console.log(
    "PASS: global navigation, project-scoped workbench, host-rendered workbench, preserved home and disabled-plugin fallback",
  );
} finally {
  await app.close();
}
