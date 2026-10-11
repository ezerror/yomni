import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
const exec = promisify(execFile);
const data = await mkdtemp(join(tmpdir(), "modera-worktree-desktop-")),
  project = join(data, "project");
const artifacts = resolve("artifacts/desktop/worktree");
await mkdir(artifacts, { recursive: true });
await mkdir(project);
const git = async (path, ...args) =>
  (
    await exec("git", ["-C", path, ...args], { windowsHide: true })
  ).stdout.trim();
await git(project, "init", "-b", "main");
await git(project, "config", "user.name", "Fixture");
await git(project, "config", "user.email", "fixture@example.invalid");
await writeFile(join(project, "seed.txt"), "base\n");
await git(project, "add", ".");
await git(project, "commit", "-qm", "seed");
await writeFile(join(project, "seed.txt"), "staged\n");
await git(project, "add", ".");
await writeFile(join(project, "seed.txt"), "working\n");
await writeFile(join(project, "untracked.txt"), "local");
const sourceStatus = await git(project, "status", "--porcelain=v1"),
  requests = [],
  errors = [];
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  if (request.url?.endsWith("models")) {
    response.end(JSON.stringify({ data: [{ id: "test" }] }));
    return;
  }
  const input = JSON.parse(body);
  requests.push(input);
  const wantsDraft = input.messages.some(
    (message) =>
      message.role === "user" &&
      JSON.stringify(message.content).includes("DRAFT_DESKTOP"),
  );
  if (
    wantsDraft &&
    !input.messages.some((message) => message.role === "tool")
  ) {
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.end(
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "desktop-draft", type: "function", function: { name: "worktree_draft", arguments: JSON.stringify({ title: "Desktop draft", instruction: "Inspect the project in a new worktree" }) } }] }, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`,
    );
    return;
  }
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.end(
    `data: ${JSON.stringify({ choices: [{ delta: { content: "WORKTREE_DONE" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let app;
try {
  const pluginRoot = bundledPluginPath("");
  app = await electron.launch({
    args: [
      "--disable-gpu",
      "--no-sandbox",
      resolve("core/tests/desktop/bootstrap.mjs"),
    ],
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
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForFunction(() => !!window.modera);
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, project);
  const setup = await page.evaluate(async (baseUrl) => {
    await window.modera.projects.importDirectory();
    const projects = await window.modera.projects.list();
    const profile = await window.modera.models.saveProfile({
      name: "Worktree test",
      protocol: "openai-chat",
      baseUrl,
      defaultModel: "test",
      models: ["test"],
      apiKey: "fixture",
    });
    return {
      projectId: projects.items.find((item) => item.source === "local").id,
      profileId: profile.id,
    };
  }, `http://127.0.0.1:${server.address().port}/v1`);
  await page.evaluate(
    (id) => window.modera.projects.select(id),
    setup.projectId,
  );
  await page.reload();
  await page.waitForFunction(() => !!window.modera);
  await page.locator(".project-select").filter({ hasText: "project" }).click();
  await page.evaluate(async (projectId) => {
    const request = {
      id: "modera.worktree.environment",
      projectId,
      sessionId: "",
      locale: "zh-CN",
    };
    await window.modera.plugins.uiRequest({
      ...request,
      action: { id: "toggle", value: "true" },
    });
    await window.modera.plugins.uiRequest({
      ...request,
      action: { id: "setIncludeLocalChanges", value: "true" },
    });
    const workbenches = await window.modera.plugins.workbenches(projectId);
    if (workbenches.some((item) => item.owner === "modera.worktree"))
      throw new Error("Unexpected Worktree workbench");
  }, setup.projectId);
  const input = page.getByRole("textbox", { name: "消息", exact: true });
  await input.fill("Inspect this isolated working directory");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(
    page.locator(".plugin-header-button[aria-label='工作树']"),
  ).toBeVisible();
  await expect.poll(() => requests.length).toBe(1);
  await expect(
    page.getByRole("button", { name: "发送", exact: true }),
  ).toBeVisible();
  const conversation = await page.evaluate(async (id) => {
    const entries = (await window.modera.conversations.list(id)).value;
    for (const item of entries) {
      const value = (await window.modera.conversations.get(item.id)).value;
      if (value.scheduledSource?.owner === "modera.worktree") return value;
    }
  }, setup.projectId);
  assert.ok(conversation);
  const path = conversation.scheduledSource.workspace.path;
  assert.equal(await git(path, "branch", "--show-current"), "");
  assert.equal(await git(path, "status", "--porcelain=v1"), sourceStatus);
  assert.equal(await readFile(join(path, "seed.txt"), "utf8"), "working\n");
  assert.equal(await git(path, "show", ":seed.txt"), "staged");
  assert.equal(await git(project, "status", "--porcelain=v1"), sourceStatus);
  await input.fill("Continue in the same directory");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(() => requests.length).toBe(2);
  await expect
    .poll(
      async () =>
        (
          await page.evaluate(
            (id) => window.modera.conversations.get(id),
            conversation.id,
          )
        ).value.run.status,
    )
    .toBe("completed");
  const after = (
    await page.evaluate(
      (id) => window.modera.conversations.get(id),
      conversation.id,
    )
  ).value;
  assert.equal(after.scheduledSource.workspace.path, path);
  await page.locator(".plugin-header-button[aria-label='工作树']").click();
  const panel = page.getByRole("dialog", { name: "工作树", exact: true });
  await expect(panel).toContainText("分离 HEAD");
  await panel
    .getByRole("textbox", { name: "modera/feature-name" })
    .fill("modera/desktop-test");
  await panel
    .getByRole("button", { name: "在此创建分支", exact: true })
    .click();
  await expect(panel).toContainText("modera/desktop-test");
  assert.equal(
    await git(path, "branch", "--show-current"),
    "modera/desktop-test",
  );
  await page.screenshot({ path: join(artifacts, "chat-worktree.png") });
  await git(path, "add", ".");
  await git(path, "commit", "-qm", "task changes");
  // Preserve source changes in its own commit before requesting the merge.
  await git(project, "add", ".");
  await git(project, "commit", "-qm", "source changes");
  await panel.getByRole("button", { name: "刷新", exact: true }).click();
  await panel
    .getByRole("button", { name: "预览合并到起点分支", exact: true })
    .click();
  await expect(
    panel.getByRole("button", { name: "确认合并", exact: true }),
  ).toBeVisible();
  await panel.getByRole("button", { name: "确认合并", exact: true }).click();
  await panel.getByRole("button", { name: "归档工作树", exact: true }).click();
  await panel.getByRole("button", { name: "确认归档", exact: true }).click();
  await expect(panel).toContainText("已归档");
  assert.equal(await git(project, "branch", "--show-current"), "main");
  assert.deepEqual(errors, []);
  await page.screenshot({ path: join(artifacts, "archived.png") });
  await page.getByRole("button", { name: "新对话", exact: true }).click();
  await page.locator(".project-select").filter({ hasText: "project" }).click();
  await page.evaluate(async (projectId) => {
    await window.modera.plugins.uiRequest({
      id: "modera.worktree.environment",
      projectId,
      sessionId: "",
      locale: "zh-CN",
      action: { id: "toggle", value: "false" },
    });
  }, setup.projectId);
  await input.fill("DRAFT_DESKTOP: save a task draft only");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect
    .poll(
      async () => {
        const pending = await page.evaluate(() =>
          window.modera.approvals.list(),
        );
        for (const item of pending) {
          assert.equal(item.call.name, "worktree_draft");
          await page.evaluate(
            (id) => window.modera.approvals.resolve(id, true, false),
            item.id,
          );
        }
        return requests.length;
      },
      { timeout: 15000 },
    )
    .toBe(4);
  await page.getByRole("button", { name: /^用时/ }).click();
  await page
    .getByRole("button", { name: /已完成 Draft a worktree task/ })
    .click();
  await expect(
    page.getByRole("button", { name: "开始工作树聊天", exact: true }),
  ).toBeVisible();
  await page.getByRole("combobox", { name: "起点分支", exact: true }).click();
  await page.getByRole("option", { name: "main", exact: true }).click();
  await page.getByRole("combobox", { name: "模型", exact: true }).click();
  await page
    .getByRole("option", { name: "Worktree test / test", exact: true })
    .click();
  await page
    .getByRole("button", { name: "开始工作树聊天", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "打开工作树聊天", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "打开工作树聊天", exact: true })
    .click();
  await expect(
    page.locator(".plugin-header-button[aria-label='工作树']"),
  ).toBeVisible();
  await page.screenshot({ path: join(artifacts, "draft-started.png") });
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({ passed: true, requests: requests.length, artifacts }),
  );
} finally {
  if (app) await app.close();
  await new Promise((done) => server.close(done));
}
