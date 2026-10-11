import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import assert from "node:assert/strict";
const data = await mkdtemp(join(tmpdir(), "modera-worktree-mode-"));
const workspace = join(data, "project");
await mkdir(workspace);
await writeFile(join(workspace, "existing.txt"), "keep");
const artifacts = resolve("artifacts/desktop/worktree-mode");
await mkdir(artifacts, { recursive: true });
const pluginRoot = bundledPluginPath("");
const requests = [];
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  requests.push(JSON.parse(body));
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.end(
    `data: ${JSON.stringify({ choices: [{ delta: { content: "Worktree task finished." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      MODERA_PLUGINS_DIR: pluginRoot,
      MODERA_TRUSTED_CORE_PLUGINS_DIR: pluginRoot,
      MODERA_DEFAULT_CONFIG: resolve("core/config/default.yml"),
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await expect(page.locator(".composer textarea")).toBeVisible();
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [directory],
    });
  }, workspace);
  const projectId = await page.evaluate(async (baseUrl) => {
    await window.modera.projects.importDirectory();
    await window.modera.models.saveProfile({
      name: "Local worktree fixture",
      protocol: "openai-chat",
      baseUrl,
      defaultModel: "fixture",
      models: ["fixture"],
      apiKey: "test",
    });
    return (await window.modera.projects.list()).activeId;
  }, `http://127.0.0.1:${server.address().port}/v1`);
  await page.reload();
  await page.locator(".composer-project-trigger").click();
  await page
    .locator(".composer-project-options")
    .getByRole("button", { name: "project", exact: true })
    .click();
  const input = page.locator(".composer textarea");
  await input.fill("/worktree");
  await expect(page.getByText("开启工作树模式", { exact: true })).toBeVisible();
  await page.getByText("工作树", { exact: true }).first().click();
  await expect(input).toHaveValue("");
  const popup = page.locator(".composer-environment");
  await expect(popup).toContainText("是否初始化 Git");
  await page.screenshot({ path: join(artifacts, "initialize.png") });
  await popup.getByRole("button", { name: "取消", exact: true }).click();
  await popup.getByRole("switch", { name: "工作树", exact: true }).click();
  await popup.getByRole("button", { name: "确认初始化", exact: true }).click();
  await expect(popup.getByRole("switch")).toBeChecked();
  const header = page.locator(".composer-project-bar");
  await expect(
    header.getByRole("button", { name: "配置本地环境", exact: true }),
  ).toBeVisible();
  const bounds = await header.boundingBox();
  const buttonBounds = await header
    .getByRole("button", { name: "配置本地环境", exact: true })
    .boundingBox();
  assert.ok(
    buttonBounds.x > bounds.x + bounds.width - 60,
    "Environment button belongs at the right end of the project bar",
  );
  await page.screenshot({ path: join(artifacts, "compact-configuration.png") });
  await popup.getByRole("menuitem", { name: /分支.*main/ }).click();
  await popup.getByLabel("分支名称", { exact: true }).fill("feature/login");
  await popup.getByRole("button", { name: "新建分支", exact: true }).click();
  await expect(popup.getByLabel("工作树起点分支", { exact: true })).toHaveValue(
    "feature/login",
  );
  await popup.getByText("分支设置", { exact: true }).click();
  await popup.screenshot({ path: join(artifacts, "configuration.png") });
  await input.click();
  await input.fill("Fix login in isolation");
  await input.press("Enter");
  await expect.poll(() => requests.length).toBe(1);
  assert.equal(
    requests[0].messages.filter((item) => item.role === "user").at(-1).content,
    "Fix login in isolation",
  );
  const conversation = await page.evaluate(async (id) => {
    const entries = await window.modera.conversations.list(id);
    const task = entries.value.find(
      (item) => item.title === "Fix login in isolation",
    );
    return (await window.modera.conversations.get(task.id)).value;
  }, projectId);
  assert.equal(conversation.scheduledSource.workspace.kind, "git-worktree");
  assert.notEqual(conversation.scheduledSource.workspace.path, workspace);
  assert.equal(conversation.scheduledSource.owner, "modera.worktree");
  await expect(
    page.getByText("Worktree task finished.", { exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: join(artifacts, "native-conversation.png") });
  console.log(
    "PASS: mode toggle, initialization confirmation, branch selection, unchanged composer text and implicit isolated native conversation",
    artifacts,
  );
} finally {
  await app?.close();
  await new Promise((done) => server.close(done));
}
