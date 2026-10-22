import { writePluginPackage } from "../../../../tools/test-plugin-package.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "modera-workbench-"));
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
        { id: "test.workbench.tasks", slot: "pal.ui.workbench" },
        { id: "test.workbench.page", slot: "pal.ui.workbench" },
      ],
    },
  },
  extensions: ["pal.ui.workbench"],
  frontends: { page: { root: "ui", entry: "index.html" } },
});
await writeFile(
  join(fixture, "index.cjs"),
  `exports.activate = async () => ({ ui: [
  { id: 'test.workbench.tasks', slot: 'pal.ui.workbench', workbench: { title: '任务验收', icon: 'clock' }, requiredPermissions: [], render: async (_request, context) => ({ title: 'Tasks', children: [{ type: 'text', text: '项目工作台：' + context.projectId }] }) },
  { id: 'test.workbench.page', slot: 'pal.ui.workbench', frontend: 'page', workbench: { title: '自定义工作台', icon: 'calendar' }, requiredPermissions: [], render: async () => ({ title: 'Custom', children: [] }) }
] });`,
);
await writeFile(
  join(fixture, "ui", "index.html"),
  '<!doctype html><html><body><aside style="width:180px">插件自定义侧栏</aside><main>插件主界面</main><script>window.palPlugin.ready()</script></body></html>',
);
const artifacts = resolve("artifacts/desktop/workbench");
await mkdir(artifacts, { recursive: true });
const app = await electron.launch({
  args: ["--disable-gpu", resolve("core/tests/desktop/bootstrap.mjs")],
  env: {
    ...process.env,
    MODERA_TEST_DATA: data,
    MODERA_PLUGINS_DIR: join(data, "plugins"),
    ELECTRON_RENDERER_URL: "",
  },
});
try {
  const page = await app.firstWindow();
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
    async () => (await window.modera.conversations.list("default")).length,
  );
  await expect(
    page.evaluate(() =>
      window.modera.plugins.uiRequest({
        id: "missing.panel",
        projectId: "default",
        sessionId: "",
        locale: "zh",
      }),
    ),
  ).rejects.toThrow();
  await page.evaluate(async () => {
    const ticket = await window.modera.plugins.prepareEnable(
      "test.workbench",
      null,
      true,
    );
    if (!ticket.ok) throw Error(JSON.stringify(ticket));
    const result = await window.modera.plugins.setEnabled(
      "test.workbench",
      null,
      true,
      ticket.value.token,
    );
    if (!result.ok) throw Error(JSON.stringify(result));
  });
  await bar.getByRole("button", { name: "任务验收", exact: true }).click();
  await expect(
    page.getByText("项目工作台：default", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".mu-chat-app-sidebar")).toBeHidden();
  await expect(page.locator(".workspace")).toBeHidden();
  assert.equal(
    await page.evaluate(
      async () => (await window.modera.conversations.list("default")).length,
    ),
    before,
  );
  await bar.getByRole("button", { name: "主页", exact: true }).click();
  await expect(composer).toHaveValue("保留输入草稿");
  const layout = await page.evaluate(() => {
    const main = document
      .querySelector(".mu-chat-app-main")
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
  await expect(page.locator(".mu-chat-app-sidebar")).toBeVisible();
  await bar.getByRole("button", { name: "设置", exact: true }).click();
  await expect(
    page.getByRole("complementary", { name: "设置分类" }),
  ).toBeVisible();
  await expect(page.locator(".mu-chat-app-sidebar")).toBeHidden();
  await bar.getByRole("button", { name: "主页", exact: true }).click();
  await expect(composer).toHaveValue("保留输入草稿");
  await page.screenshot({ path: join(artifacts, "home.png") });
  await bar.getByRole("button", { name: "自定义工作台", exact: true }).click();
  await expect(
    page.locator(".plugin-workbench .plugin-frontend-surface"),
  ).toBeVisible();
  try {
    await expect
      .poll(() =>
        app.evaluate(
          ({ webContents }) =>
            webContents
              .getAllWebContents()
              .filter((item) => item.getURL().startsWith("df-plugin-ui:"))
              .length,
        ),
      )
      .toBe(1);
  } catch (error) {
    console.log(await page.locator(".plugin-workbench").textContent());
    console.log(
      await page.locator(".plugin-frontend-surface").evaluate((node) => ({
        bounds: node.getBoundingClientRect().toJSON(),
        parents: Array.from(
          (function* () {
            for (let item = node; item; item = item.parentElement) yield item;
          })(),
        ).map((item) => ({ class: item.className, height: item.clientHeight })),
      })),
    );
    throw error;
  }
  await expect(page.locator(".plugin-frontend-error")).toHaveCount(0);
  await page.screenshot({ path: join(artifacts, "custom.png") });
  await page.evaluate(() =>
    window.modera.plugins.setEnabled("test.workbench", null, false),
  );
  await expect(page.locator(".workspace")).toBeVisible();
  await expect(composer).toHaveValue("保留输入草稿");
  await expect(
    bar.getByRole("button", { name: "自定义工作台", exact: true }),
  ).toHaveCount(0);
  await page.evaluate(() =>
    localStorage.setItem("modera.theme", JSON.stringify({ mode: "dark" })),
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
    bar.getByRole("button", { name: "设置", exact: true }),
  ).toBeVisible();
  await expect(bar.locator(".notification-entry")).toBeVisible();
  await page.screenshot({ path: join(artifacts, "home-dark.png") });
  console.log(
    "PASS: global navigation, project-scoped workbench, custom frontend, preserved home and disabled-plugin fallback",
  );
} finally {
  await app.close();
}
