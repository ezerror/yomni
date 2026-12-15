import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import {
  nativeContributionCall,
  nativeServiceCall,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";

const host = process.cwd();
const artifacts = join(
  host,
  "artifacts/desktop",
  "conversation-naming-" + Date.now(),
);
console.log(artifacts);
const profile = join(artifacts, "profile");
const workspace = join(artifacts, "workspace");
await mkdir(profile, { recursive: true });
await mkdir(workspace);
const configPath = join(artifacts, "config.yml");
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
config.profiles.default.plugins["yomni.memory"].enabled = false;
await writeFile(configPath, stringify(config));
const plugins = await prepareBundledPlugins();
const fixture = await readFile(
  join(host, "../../plugins/model-cli/tests/fixtures/mock-codex.cjs"),
  "utf8",
);
const cli = join(artifacts, "codex.cjs");
await writeFile(
  cli,
  fixture.replace(
    "function complete() {",
    'function complete() { notify("thread/name/updated", { threadName: "项目构建检查" });',
  ),
);
const app = await electron.launch({
  args: ["--disable-gpu", join(host, "tests/desktop/bootstrap.mjs")],
  cwd: host,
  env: {
    ...process.env,
    CODEX_HOME: join(artifacts, "codex"),
    YOMNI_TEST_DATA: profile,
    YOMNI_DATA_DIR: profile,
    YOMNI_DEFAULT_CONFIG: configPath,
    YOMNI_PLUGINS_DIR: plugins,
    YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
    ELECTRON_RENDERER_URL: "",
  },
  timeout: 45000,
});
const titles = [];
let release;
const gate = new Promise((resolve) => {
  release = resolve;
});
let releaseSecond;
const secondGate = new Promise((resolve) => {
  releaseSecond = resolve;
});
const server = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  const naming = JSON.stringify(body.messages).includes(
    "Give this conversation a brief",
  );
  if (naming) {
    titles.push(body);
    await (titles.length === 1 ? gate : secondGate);
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const content = naming ? "深色主题切换检查" : "检查完成";
  res.write(
    "data: " +
      JSON.stringify({ choices: [{ index: 0, delta: { content } }] }) +
      "\n\n",
  );
  res.end(
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
  );
});
let page;
try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  page = await workbenchPage(app);
  const call = (alias, method, input = {}, scope) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
      scope ? { scope } : undefined,
    );
  const capture = async (name) => {
    await page.waitForTimeout(550);
    await page.screenshot({
      path: join(artifacts, name + ".png"),
      animations: "disabled",
    });
  };
  await expect(
    page.locator(".composer :is(textarea,.composer-rich-input):visible").last(),
  ).toBeVisible({ timeout: 30000 });
  await resizeNativeWorkbench(app, page, 1100, 800);
  await nativeServiceCall(page, "appearance", "setMode", { mode: "light" });
  const model = "review-fixture";
  const api = await call("modelOperations", "save", {
    name: "Title QA",
    protocol: "openai-chat",
    baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
    apiKey: "local-test",
    models: [model],
    defaultModel: model,
    enabled: true,
  });
  await call("projectOperations", "importDirectory", {
    path: workspace,
    displayName: "Title QA",
  });
  const project = (await call("projects", "list")).items.find(
    (row) => row.path === workspace,
  );
  const row = (id) =>
    page
      .locator('.app-sidebar [data-sidebar-session="' + id + '"]:visible')
      .last();
  const start = async (selection, content) => {
    const projectId = project.id;
    const { id } = await call(
      "workflowWrite",
      "create",
      { args: [projectId] },
      { projectId },
    );
    const scope = { projectId, sessionId: id };
    await call(
      "runsCommands",
      "start",
      { args: [{ ...scope, content, selection }] },
      scope,
    );
    await expect(row(id)).toBeVisible({ timeout: 15000 });
    await row(id).click();
    return id;
  };
  const question = "请检查设置页切换深色主题时会不会闪烁";
  const selection = { profileId: api.id, model, reasoningEffort: "none" };
  const id = await start(selection, question);
  await expect(row(id)).toContainText(question);
  await expect(page.getByText("检查完成", { exact: true }).first()).toBeVisible(
    { timeout: 15000 },
  );
  await expect.poll(() => titles.length).toBe(1);
  assert.equal(titles[0].tools?.length ?? 0, 0);
  await capture("seed");
  release();
  await expect(row(id)).toContainText("深色主题切换检查", { timeout: 10000 });
  await capture("generated");
  const manual = await start(selection, "整理本周会议记录");
  await expect.poll(() => titles.length, { timeout: 10000 }).toBe(2);
  const rename = async () => {
    await row(manual).click({ button: "right" });
    const option = page.getByRole("menuitem", { name: /重命名|Rename/ });
    await expect(option).toBeVisible();
    await option.click();
    return page.locator(".conversation-inline-edit input:visible");
  };
  const cancelled = await rename();
  await cancelled.fill("不保存");
  await cancelled.press("Escape");
  await expect(row(manual)).toContainText("整理本周会议记录");
  const field = await rename();
  await field.fill("我的周会");
  await field.press("Enter");
  await expect(row(manual)).toContainText("我的周会");
  releaseSecond();
  const native = await call("connectionOperations", "save", {
    name: "Local Codex",
    adapterId: "codex",
    executable: cli,
    authentication: "isolated-cli",
    models: ["fixture"],
    enabled: true,
  });
  const second = await start(
    { profileId: native.id, model: "fixture", reasoningEffort: "none" },
    "帮我看看这个项目能否正常构建",
  );
  await expect(row(second)).toContainText("项目构建检查", { timeout: 15000 });
  await expect(
    page.getByText("native answer", { exact: true }).first(),
  ).toBeVisible();
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 820, 760);
  await page.reload();
  await expect(row(second)).toContainText("项目构建检查", { timeout: 15000 });
  await expect(row(id)).toContainText("深色主题切换检查");
  await expect(row(manual)).toContainText("我的周会");
  assert.equal(titles.length, 2);
  await capture("reopened");
  console.log("Live title changes and reload passed");
} catch (error) {
  if (page) {
    await page.screenshot({ path: join(artifacts, "failure.png") });
    console.log(
      (await page.locator("body").innerText()).slice(0, 450),
      titles.length,
    );
  }
  throw error;
} finally {
  release();
  releaseSecond();
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  server.closeAllConnections();
  server.close();
}
