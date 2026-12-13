// The inbox fixture and its interactive states live in inbox.e2e.mjs.
import { createServer } from "node:http";
import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { localAuthFixture } from "./local-auth-fixture.mjs";
import {
  nativeContributionCall,
  prepareAccount,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = join(
  host,
  "artifacts/desktop/workbenches",
  String(Date.now()),
);
const output = process.env.YOMNI_SCREENS
  ? resolve(process.env.YOMNI_SCREENS)
  : artifacts;
const profile = join(artifacts, "profile");
process.chdir(host);
await mkdir(output, { recursive: true });
await mkdir(profile, { recursive: true });
await writeFile(join(profile, "gallery.json"), "[]");
const bundled = await prepareBundledPlugins();
const config = parse(await readFile("config/default.yml", "utf8"));
const auth = await localAuthFixture();
config.profiles.default.plugins["yomni.user-accounts"].config = auth.config;
const env = {
  ...process.env,
  YOMNI_DATA_DIR: profile,
  YOMNI_TEST_DATA: profile,
  YOMNI_DEFAULT_CONFIG: join(artifacts, "default.yml"),
  YOMNI_PLUGINS_DIR: bundled,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: bundled,
  ELECTRON_RENDERER_URL: "",
};
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_CONFIG",
  "YOMNI_DEV_BRIDGE_DIR",
  "GH_TOKEN",
  "GITHUB_TOKEN",
])
  delete env[key];
const result = { artifacts, screenshots: [], layoutChecks: [], errors: [] };
let app, page;
const call = (alias, method, input = {}) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
const button = (name) => page.getByRole("button", { name, exact: true });

const modelServer = createServer(async (req, res) => {
  let body = "";
  for await (const part of req) body += part;
  if (!body) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "local-preview" }] }));
    return;
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const send = (delta, finish_reason) =>
    res.write(
      "data: " +
        JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) +
        "\n\n",
    );
  send({ content: "设计评审已完成，下一步整理反馈。" }, null);
  send({}, "stop");
  res.end("data: [DONE]\n\n");
});
await new Promise((done) => modelServer.listen(0, "127.0.0.1", done));
try {
  await writeFile(env.YOMNI_DEFAULT_CONFIG, stringify(config));
  app = await electron.launch({
    args: [join(host, "tests/desktop/market-gallery-bootstrap.mjs")],
    cwd: host,
    env,
  });
  page = await workbenchPage(app);
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => result.errors.push(error.message));
  await prepareAccount(page, auth.credentials);
  await expect(page.locator(".application-layout")).toBeVisible();
  await resizeNativeWorkbench(app, page, 1440, 960);
  await call("appearance", "setMode", { mode: "dark" });
  const shot = async (name) => {
    await page.mouse.move(2, 200);
    await page.evaluate(() => document.fonts.ready.then(() => {}));
    await page.waitForTimeout(550);
    const path = join(output, name + ".png");
    const overflow = await page
      .locator(
        ".yomni-workbench-collection:visible, .yomni-workbench-collection .yomni-management-content:visible, .connector-collection:visible, .connector-toolbar:visible, .yomni-workbench-rows:visible, .channels-editor:visible, .scheduler-detail:visible, .yomni-management-header-content:visible",
      )
      .evaluateAll((els) =>
        els
          .filter(
            (el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2,
          )
          .map((el) => [el.className, el.scrollWidth - el.clientWidth]),
      );
    if (overflow.length) console.log("overflow", name, overflow);
    result.layoutChecks.push({ name, overflow });
    await page.screenshot({ path });
    console.log(name);
  };
  const clickBench = async (name) => {
    await page
      .locator('[data-workbench-id="' + name + '"]')
      .first()
      .click();
    await page.waitForTimeout(550);
  };
  await expect(
    page.locator('[data-workbench-id="connectors"]').first(),
  ).toBeVisible();
  await call("appearance", "setMode", { mode: "light" });
  await clickBench("connectors");
  await expect(page.locator(".connector-rows").first()).toBeVisible();
  await expect(page.locator(".connector-rows").first()).toContainText("智能体");
  await shot("connections");
  await page
    .locator(".connector-toolbar .yomni-select-trigger")
    .first()
    .click();
  await shot("statuses");
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: /连接器目录/ }).click();
  await shot("catalog");
  const search = page.locator(".connector-toolbar input").first();
  await search.fill("Notion");
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await search.fill("Notion");
  await search.press("Enter");
  await expect(page.locator(".connector-detail")).toBeVisible();
  await shot("service");
  await page.locator(".connector-back").click();
  await expect(
    page.locator(".connector-grid .yomni-catalog-card-open").first(),
  ).toBeFocused();
  await expect(search).toHaveValue("Notion");
  await page
    .locator(".connector-settings .yomni-settings-heading-actions button")
    .first()
    .click();
  await shot("mcp");
  await page.locator(".connector-custom-form summary").press("Enter");
  await shot("timeouts");
  await page.locator(".connector-back").click();
  const workspace = join(artifacts, "workspace");
  await mkdir(workspace, { recursive: true });
  await call("projectOperations", "importDirectory", {
    path: workspace,
    displayName: "产品设计",
  });
  const fixture = await call("modelOperations", "save", {
    name: "Local test",
    protocol: "openai-chat",
    baseUrl: "http://127.0.0.1:" + modelServer.address().port + "/v1",
    apiKey: "local-fixture-only",
    defaultModel: "local-preview",
    models: ["local-preview"],
    enabled: true,
  });
  await call("modelOperations", "setDefault", {
    selection: {
      profileId: fixture.id,
      model: "local-preview",
      reasoningEffort: "none",
    },
  });
  await clickBench("yomni.workflow.workbench");
  await button("新建工作流").first().click();
  const titleField = page.locator("#yomni-workflow-name input");
  await titleField.fill("收集本周项目动态");
  await titleField.press("Enter");
  await shot("canvas");
  await button("节点操作").last().click();
  await page.getByRole("menuitem", { name: "配置节点" }).click();
  await page
    .getByRole("textbox", { name: "提示词", exact: true })
    .fill("汇总本周各项目的进展，列出下一步计划。");
  await shot("node");
  await button("关闭详情").click();
  await button("保存工作流").click();
  await expect(
    page.getByRole("status").filter({ hasText: "已保存" }),
  ).toBeVisible();
  await button("返回工作流列表").click();
  await expect(page.locator(".yomni-wf-thumbnail").first()).toBeVisible();
  await shot("workflows");
  await button("执行 收集本周项目动态").click();
  await expect(page.locator(".yomni-wf-run-detail")).toBeVisible();
  await expect(page.locator(".yomni-wf-run-detail")).toContainText("已完成");
  await shot("run");
  await page.locator(".yomni-wf-back").click();
  await page.getByRole("tab", { name: /运行记录/ }).click();
  await expect(page.locator(".yomni-wf-run-row")).toBeVisible();
  await shot("history");
  await clickBench("yomni.channels.workbench");
  await page.getByRole("tab", { name: /所有通道/ }).click();
  await shot("directory");
  const channel = page
    .locator(".channels-catalog .yomni-catalog-card-open")
    .filter({ hasText: "MQTT" })
    .first();
  await channel.press("Enter");
  const editor = page.locator(".channels-editor");
  await expect(editor).toBeVisible();
  await editor
    .getByRole("textbox", { name: "名称", exact: true })
    .fill("产品反馈");
  await editor.getByRole("textbox", { name: "服务器地址" }).fill("127.0.0.1");
  await shot("channel-editor");
  const enabled = editor.getByRole("switch", { name: "启用", exact: true });
  if (await enabled.isChecked()) await enabled.click();
  await expect(enabled).not.toBeChecked();
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(editor).toBeHidden();
  await shot("channels");
  await page
    .locator(".channels-grid .yomni-catalog-card-open")
    .filter({ hasText: "产品反馈" })
    .first()
    .press("Enter");
  await expect(page.locator(".channels-detail")).toContainText("产品反馈");
  await shot("channel-detail");
  await clickBench("yomni.scheduler.workbench");
  await button("新建任务").first().click();
  const task = page.locator(".scheduler-editor");
  await task.getByRole("textbox", { name: "任务名称" }).fill("每周项目进展");
  await task
    .getByRole("textbox", { name: "任务内容" })
    .fill("汇总本周的设计评审和反馈，列出下周跟进项。");
  await expect(
    task.getByRole("switch", { name: "立即执行" }),
  ).not.toBeChecked();
  await shot("schedule-editor");
  await button("保存任务").click();
  await expect(task).toBeHidden();
  await shot("schedule");
  const taskSearch = page.getByRole("textbox", { name: "搜索任务" });
  await taskSearch.fill("zzzz");
  await taskSearch.press("Escape");
  await expect(taskSearch).toHaveValue("");
  const taskOpener = page.locator(".scheduler-card-main").first();
  await taskOpener.press("Enter");
  await expect(page.locator(".scheduler-detail")).toBeVisible();
  await shot("task");
  await button("任务管理").press("Enter");
  await shot("task-more");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await button("账户菜单").click();
  await page.getByRole("menuitem", { name: "外观", exact: true }).hover();
  await page.getByRole("menuitem", { name: "语言", exact: true }).hover();
  await page.getByRole("menuitem", { name: "English", exact: true }).click();
  await expect(button("Account menu")).toBeVisible();
  await call("appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 800, 760);
  await clickBench("yomni.scheduler.workbench");
  await page.locator(".scheduler-card-main").first().press("Enter");
  await expect(page.locator(".scheduler-detail")).toBeVisible();
  await expect(button("Back to tasks")).toBeVisible();
  await shot("task-en");
  await button("Back to tasks").click();
  await shot("schedule-en");
  await button("New task").first().click();
  await shot("schedule-editor-en");
  await button("Cancel").first().click();
  await clickBench("yomni.channels.workbench");
  await shot("channels-en");
  await page
    .locator(".channels-grid .yomni-catalog-card-open")
    .first()
    .press("Enter");
  await shot("channel-detail-en");
  await button("Edit channel").first().click();
  await shot("channel-editor-en");
  await page.keyboard.press("Escape");
  await expect(page.locator(".channels-editor")).toHaveCount(0);
  await clickBench("yomni.workflow.workbench");
  await page
    .getByRole("tab", { name: /Workflows/ })
    .first()
    .click();
  await shot("workflows-en");
  await page
    .locator(".yomni-wf-definition-grid .yomni-catalog-card-open")
    .first()
    .press("Enter");
  await shot("workflow-editor-en");
  await clickBench("connectors");
  await shot("connections-en");
  await page.getByRole("tab", { name: /Catalog/ }).click();
  await shot("catalog-en");
  await page
    .locator(".connector-card")
    .filter({ hasText: "Notion" })
    .first()
    .locator(".yomni-catalog-card-open")
    .press("Enter");
  await shot("service-en");
  await page.locator(".connector-back").click();
  await button("Add custom connector").click();
  await shot("mcp-en");
  assert.deepEqual(
    result.layoutChecks.filter((item) => item.overflow.length),
    [],
  );
  console.log(output);
  assert.deepEqual(result.errors, []);
} catch (error) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(output, "failure.png") });
    console.log((await page.locator("body").ariaSnapshot()).slice(-860));
  }
  throw error;
} finally {
  if (app) await app.close();
  await auth.close();
  modelServer.closeAllConnections();
  await new Promise((done) => modelServer.close(done));
}
