import { writePluginPackage } from "../../../../tools/test-plugin-package.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { accountPage, setupAdministrator } from "./account-pages.mjs";

const data = await mkdtemp(join(tmpdir(), "yomni-workbench-navigation-"));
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
const artifacts = resolve("artifacts/desktop/workbench-navigation");
await mkdir(artifacts, { recursive: true });
const env = {
  ...process.env,
  YOMNI_TEST_DATA: data,
  YOMNI_PLUGINS_DIR: join(data, "plugins"),
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
let page;
try {
  app = await electron.launch({
    args: ["--disable-gpu", resolve("tests/desktop/bootstrap.mjs")],
    env,
  });
  page = await setupAdministrator(app, await accountPage(app), {
    username: "workbench-navigation",
    password: "Workbench-navigation-2026",
  });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.evaluate(async () => {
    localStorage.setItem("yomni.locale", "zh-CN");
    localStorage.setItem("yomni.settingsPresentation", "page");
    localStorage.setItem("yomni.sidebar.project-sort", "manual");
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
  await page.evaluate(async () => {
    for (const title of [
      "第一条拖动对话",
      "第二条拖动对话",
      "第三条拖动对话",
    ]) {
      const result = await window.yomni.conversations.create("independent");
      if (!result.ok) throw Error(JSON.stringify(result));
      const updated = await window.yomni.conversations.update(result.value.id, {
        title,
      });
      if (!updated.ok) throw Error(JSON.stringify(updated));
    }
  });
  await page.reload();
  const entry = (id) => page.locator(`[data-workbench-id="${id}"]`);
  const dock = page.locator(".app-sidebar-workbenches");
  const contextMove = async (id, label) => {
    await entry(id).click({ button: "right" });
    await page.getByRole("menuitem", { name: label, exact: true }).click();
  };
  const rows = page.locator(".conversation-sort-item");
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toHaveAttribute("draggable", "true");
  const before = await rows.allTextContents();
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  await rows.first().dispatchEvent("dragstart", { dataTransfer: transfer });
  const lastRect = await rows.last().boundingBox();
  await rows.last().dispatchEvent("dragover", {
    dataTransfer: transfer,
    clientY: lastRect.y + lastRect.height - 2,
  });
  await expect(rows.last().locator(".sidebar-drop-after")).toBeVisible();
  await page.screenshot({
    path: join(artifacts, "conversation-drag-marker.png"),
  });
  await rows.last().dispatchEvent("drop", {
    dataTransfer: transfer,
    clientY: lastRect.y + lastRect.height - 2,
  });
  await expect(rows.last()).toContainText(before[0].trim());
  await expect(page.locator(".sidebar-drop-indicator")).toHaveCount(0);
  await rows.last().dragTo(rows.first(), { targetPosition: { x: 30, y: 2 } });
  await expect(rows.first()).toContainText(before[0].trim());
  await expect(entry("test.workbench.tasks")).toBeVisible();
  await entry("test.workbench.tasks").click();
  await expect(
    page.getByRole("region", { name: "任务验收", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".yomni-chat-app-sidebar")).toBeHidden();
  await page.getByRole("button", { name: "主页", exact: true }).click();
  await expect(dock).toBeVisible();
  await entry("test.workbench.tasks").dispatchEvent("dragstart", {
    dataTransfer: transfer,
  });
  const dockRect = await dock.boundingBox();
  await dock.dispatchEvent("dragover", {
    dataTransfer: transfer,
    clientY: dockRect.y + 3,
  });
  await expect(dock.locator(".sidebar-drop-indicator")).toHaveCount(1);
  await page.screenshot({ path: join(artifacts, "workbench-drag-marker.png") });
  await dock.dispatchEvent("dragleave");
  await entry("test.workbench.tasks").dragTo(dock);
  await expect(
    dock.locator('[data-workbench-id="test.workbench.tasks"]'),
  ).toBeVisible();
  await entry("test.workbench.tasks").click();
  await expect(
    page.getByRole("region", { name: "任务验收", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".yomni-chat-app-sidebar")).toBeVisible();
  await expect(page.getByRole("button", { name: /^消息，/ })).toHaveCount(1);
  await expect(page.locator(".app-sidebar-header-action")).toBeVisible();
  await expect(
    page.locator(".app-sidebar").getByRole("button", { name: /^消息，/ }),
  ).toBeVisible();
  await expect(
    page.locator(".activity-bar").getByRole("button", { name: /^消息，/ }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "账户菜单", exact: true }).click();
  await page.getByRole("menuitem", { name: /^设置/ }).click();
  await expect(page.locator(".yomni-chat-app-sidebar")).toBeHidden();
  await expect(
    page.getByRole("complementary", { name: "设置分类" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^消息，/ })).toHaveCount(1);
  await expect(
    page.locator(".activity-bar").getByRole("button", { name: /^消息，/ }),
  ).toBeVisible();
  await page.screenshot({ path: join(artifacts, "docked-settings.png") });
  await page.getByRole("button", { name: "主页", exact: true }).click();

  await page.locator(".app-sidebar-new").filter({ hasText: "新对话" }).click();
  await expect(page.locator(".workspace")).toBeVisible();
  await contextMove("test.workbench.page", "移到新对话下方");
  await expect(page.locator(".activity-bar")).toBeVisible();
  await contextMove("plugins", "移到新对话下方");
  await expect(page.locator(".activity-bar")).toBeVisible();
  await contextMove("connectors", "移到新对话下方");
  await expect(page.locator(".activity-bar")).toHaveCount(0);
  await expect(page.locator(".app-sidebar-navigation-footer")).toBeVisible();
  await page
    .locator(".app-sidebar-navigation-footer")
    .getByRole("button", { name: "账户菜单", exact: true })
    .click();
  await page.getByRole("menuitem", { name: /^设置/ }).click();
  await expect(
    page.getByRole("complementary", { name: "设置分类" }),
  ).toBeVisible();
  await expect(dock).toBeHidden();
  await expect(page.locator(".activity-bar")).toBeVisible();
  await expect(page.getByRole("button", { name: /^消息，/ })).toHaveCount(1);
  await page.screenshot({ path: join(artifacts, "merged-settings.png") });
  await page.getByRole("button", { name: "主页", exact: true }).click();
  await expect(page.locator(".activity-bar")).toHaveCount(0);
  await page.locator(".app-sidebar-new").filter({ hasText: "新对话" }).click();
  await expect(page.locator(".workspace")).toBeVisible();
  const connectorBounds = await entry("connectors").boundingBox();
  await entry("test.workbench.tasks").dragTo(entry("connectors"), {
    targetPosition: { x: 30, y: Math.floor(connectorBounds.height * 0.8) },
  });
  await expect(dock.locator("[data-workbench-id]").last()).toHaveAttribute(
    "data-workbench-id",
    "test.workbench.tasks",
  );
  await page.screenshot({ path: join(artifacts, "merged-light.png") });
  await page.reload();
  await expect(page.locator(".activity-bar")).toHaveCount(0);
  await expect(dock.locator("[data-workbench-id]")).toHaveCount(4);
  await page.locator(".app-sidebar-new").filter({ hasText: "新对话" }).click();
  await expect(dock).toBeVisible();
  // A newly requested conversation refreshes descriptors without resetting placement.
  await expect(dock.locator("[data-workbench-id]")).toHaveCount(4);
  await entry("test.workbench.tasks").click();
  await expect(
    page.getByRole("region", { name: "任务验收", exact: true }),
  ).toBeVisible();
  await expect(dock).toBeVisible();
  await contextMove("test.workbench.tasks", "移回左侧按钮栏");
  await expect(
    page.locator('.activity-bar [data-workbench-id="test.workbench.tasks"]'),
  ).toBeVisible();
  await page.getByRole("button", { name: "主页", exact: true }).click();
  await entry("test.workbench.page").dragTo(
    page.locator(".activity-bar-primary"),
  );
  await expect(
    page.locator('.activity-bar [data-workbench-id="test.workbench.page"]'),
  ).toBeVisible();
  await page.screenshot({ path: join(artifacts, "docked-light.png") });
  await page.evaluate(() =>
    localStorage.setItem("yomni.theme", JSON.stringify({ mode: "dark" })),
  );
  await page.reload();
  await expect(dock.locator('[data-workbench-id="plugins"]')).toBeVisible();
  await page.screenshot({ path: join(artifacts, "docked-dark.png") });
  await page.setViewportSize({ width: 820, height: 600 });
  await expect(dock).toBeVisible();
  await page.screenshot({ path: join(artifacts, "compact.png") });
  assert.deepEqual(errors, []);
  console.log(
    "PASS: native drag both directions, context placement, merge and restore, workbench/new chat switching, reload persistence, theme and compact screenshots.",
  );
} catch (error) {
  await page
    ?.screenshot({ path: join(artifacts, "failure.png") })
    .catch(() => {});
  throw error;
} finally {
  await app?.close();
  console.log(`Navigation evidence: ${artifacts}`);
}
