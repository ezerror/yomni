import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { nativeContributionCall, nativeServiceCall, workbenchPage } from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const output = join(host, "artifacts/desktop");
await mkdir(output, { recursive: true });
const artifacts = await mkdtemp(join(output, "sidebar-worktree-cards-"));
const repo = join(artifacts, "git-demo");
const linked = join(artifacts, "sidebar-redesign");
const detached = join(artifacts, "review-snapshot");
const folder = await mkdtemp(join(tmpdir(), "yomni-sidebar-folder-"));
await mkdir(repo);
const exec = promisify(execFile);
const git = async (...args) => (await exec("git", ["-C", repo, ...args], { windowsHide: true })).stdout.trim();
await git("init", "-b", "main");
await git("-c", "user.name=Sidebar Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "Fixture");
await git("worktree", "add", "-b", "feat/session-cards", linked);
await git("worktree", "add", "--detach", detached, "HEAD");
const shortHead = (await git("rev-parse", "HEAD")).slice(0, 8);

const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
const configPath = join(artifacts, "config.yml");
await writeFile(configPath, stringify(config));
const profile = join(artifacts, "profile");
const bundled = process.env.YOMNI_E2E_PLUGINS ?? await prepareBundledPlugins();
const allowFinish = Promise.withResolvers();
const model = createServer(async (request, response) => {
  if (request.url?.endsWith("/models")) {
    response.end(JSON.stringify({ data: [{ id: "fixture" }] }));
    return;
  }
  request.resume();
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.flushHeaders();
  await allowFinish.promise;
  response.end('data: {"choices":[{"delta":{"content":"工作已完成"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
});
await new Promise((resolve) => model.listen(0, "127.0.0.1", resolve));
const app = await electron.launch({
  cwd: host,
  args: ["--disable-gpu", join(host, "tests/desktop/bootstrap.mjs")],
  env: {
    ...process.env,
    YOMNI_DATA_DIR: profile,
    YOMNI_TEST_DATA: profile,
    YOMNI_DEFAULT_CONFIG: configPath,
    YOMNI_PLUGINS_DIR: bundled,
    YOMNI_TRUSTED_CORE_PLUGINS_DIR: bundled,
    ELECTRON_RENDERER_URL: "",
  },
});
try {
  const page = await workbenchPage(app);
  page.on("pageerror", (error) => console.error(error));
  page.on("console", (message) => {
    if (message.type() === "error") console.error(message.text());
  });
  page.setDefaultTimeout(15000);
  const sidebar = page.locator(".app-sidebar:visible");
  const cards = sidebar.locator(".app-sidebar-work-scroll");
  const screenshotCards = async (file) => {
    const frame = await sidebar.boundingBox();
    const list = await cards.boundingBox();
    await page.screenshot({
      path: join(artifacts, file),
      animations: "disabled",
      clip: { x: frame.x, y: list.y, width: frame.width, height: list.height },
    });
  };
  const skip = page.getByRole("button", { name: /Skip sign-in|Skip login|跳过登录/i });
  await expect(sidebar.or(skip).first()).toBeVisible({ timeout: 20000 });
  if (await skip.isVisible()) await skip.click();
  const call = (alias, method, input = {}, options) => nativeContributionCall(
    page, ["yomni.app-shell.workspace"], alias, method, input, options,
  );
  const write = (method, ...args) => call("workflowWrite", method, { args });
  const run = (method, ...args) => call("workflowRuns", method, { args });
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await page.reload();
  await expect(sidebar).toBeVisible();
  const newConversation = sidebar.locator(".app-sidebar-new");
  const chooser = page.getByRole("dialog", { name: "选择项目" });
  await newConversation.click();
  await expect(chooser).toBeVisible();
  await expect(chooser.getByRole("menuitem")).toHaveCount(1);
  await expect(chooser.getByRole("menuitem", { name: "添加项目…" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(chooser).toBeHidden();
  const modelProfile = await call("modelOperations", "save", {
    name: "Sidebar fixture", protocol: "openai-chat", apiKey: "fixture",
    baseUrl: `http://127.0.0.1:${model.address().port}/v1`,
    defaultModel: "fixture", models: ["fixture"], enabled: true,
  });
  const editor = page.locator(".composer textarea:visible").last();
  const send = page.getByRole("button", { name: "发送", exact: true }).last();
  await editor.fill("输入后再选择项目");
  await send.click();
  await expect(chooser).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(editor).toHaveValue("输入后再选择项目");
  await send.click();
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, repo);
  await chooser.getByRole("menuitem", { name: "添加项目…" }).click();
  await page.getByRole("button", { name: "添加本地目录" }).click();
  await page.getByRole("textbox", { name: "项目名称" }).fill("git-demo");
  await page.getByRole("dialog").getByRole("button", { name: "添加项目", exact: true }).click();
  await expect(chooser).toBeHidden();
  await expect(page.locator(".composer-project-picker:visible").last()).toContainText("git-demo");
  await expect(editor).toHaveValue("输入后再选择项目");
  await editor.fill("");
  await call("projectOperations", "importDirectory", { path: folder, displayName: "design-notes" });
  const { items } = await call("projects", "list");
  const gitProject = items.find(({ name }) => name === "git-demo");
  const folderProject = items.find(({ name }) => name === "design-notes");
  const create = async (projectId, title, path, agentName) => {
    const session = await write("create", projectId);
    await write("update", session.id, { title });
    await write("appendUiMessage", session.id, projectId, {
      id: crypto.randomUUID(), role: "assistant", content: "可以继续处理这项工作。", createdAt: new Date().toISOString(),
    });
    if (path) {
      const resource = await call("workspaceResources", "register", { path });
      await call("workspaceBindings", "bind", {
        projectId, sessionId: session.id, resource: { resourceId: resource.id, path: resource.path },
      });
    }
    if (agentName) {
      const runId = crypto.randomUUID();
      const startMessageId = crypto.randomUUID();
      const startedAt = new Date().toISOString();
      await run("beginRun", session.id, projectId, {
        id: startMessageId, role: "user", content: title, createdAt: startedAt,
      }, {
        version: 1, runId, startMessageId, agentName, phase: "model", status: "starting",
        startedAt, updatedAt: startedAt,
      });
      await run("finishRun", session.id, projectId, runId, "completed");
    }
    return session.id;
  };
  const task = "创建一个 Todo 应用";
  const mainId = await create(gitProject.id, task, undefined, "Codex");
  const detachedId = await create(gitProject.id, task, detached);
  const linkedId = await create(gitProject.id, task, linked, "Pi");
  const folderId = await create(folderProject.id, "整理设计参考资料");
  const legacyId = await create(undefined, "以前的无项目会话");
  await page.evaluate((unreadId) => {
    localStorage.setItem("yomni.locale", "zh-CN");
    localStorage.setItem("yomni.sidebar.width", "272");
    localStorage.setItem("yomni.conversations.unread", JSON.stringify([unreadId]));
  }, mainId);
  await page.reload();
  await expect(sidebar).toBeVisible();
  await call("runsCommands", "start", { args: [{
    sessionId: detachedId,
    projectId: gitProject.id,
    content: "检查待办列表的排序。",
    selection: { profileId: modelProfile.id, model: "fixture", reasoningEffort: "none" },
  }] }, { scope: { projectId: gitProject.id, sessionId: detachedId } });
  const tree = sidebar.locator(`.project-tree[data-project-id="${gitProject.id}"]`);
  const recent = (id) => sidebar.locator(`[data-sidebar-session="${id}"]:visible`).last();
  const inProject = (id) => tree.locator(`[data-sidebar-session="${id}"]`);
  if (!await inProject(mainId).isVisible()) await tree.locator(".project-select").click();

  await expect(inProject(mainId)).toBeVisible();
  await expect(inProject(mainId).locator(".yomni-sidebar-card-content")).toHaveCount(0);
  await expect(inProject(mainId).locator("..").locator(".sidebar-status-unread")).toBeVisible();
  await screenshotCards("classic.png");
  const projectMenu = sidebar.locator(".project-group-menu > .yomni-menu-trigger");
  const chooseSetting = async (trigger, section, name, screenshot) => {
    await page.mouse.move(560, 80);
    await trigger.focus();
    await trigger.press("Enter");
    const submenu = page.getByRole("menuitem", { name: section, exact: true });
    await expect(submenu).toBeVisible();
    await submenu.focus();
    await submenu.press("ArrowRight");
    const choice = page.getByRole("menuitem", { name, exact: true });
    await expect(choice).toBeVisible();
    await expect(submenu).toHaveAttribute("aria-expanded", "true");
    if (screenshot) {
      await expect.poll(() => choice.evaluate((entry) =>
        getComputedStyle(entry.closest(".yomni-popover-morph")).clipPath,
      )).toBe("none");
      await page.screenshot({ path: join(artifacts, screenshot), animations: "disabled" });
    }
    await choice.press("Enter");
  };
  const chooseStyle = (name, screenshot) => chooseSetting(projectMenu, "会话样式", name, screenshot);
  await chooseStyle("详细卡片", "style-menu.png");

  await expect(inProject(mainId).locator(".yomni-sidebar-worktree-label")).toHaveText("main");
  await expect(inProject(detachedId).locator(".yomni-sidebar-worktree-label")).toContainText(shortHead);
  await expect(inProject(linkedId).locator(".yomni-sidebar-worktree-primary")).toHaveText("feat/session-cards");
  await expect(inProject(linkedId).locator(".yomni-sidebar-worktree-secondary")).toBeHidden();
  for (const [id, agent] of [[mainId, "Codex"], [detachedId, "Yomni"], [linkedId, "Pi"]]) {
    await expect(inProject(id).locator(".yomni-sidebar-card-agent")).toHaveText(agent);
    await expect(recent(id).locator(".yomni-sidebar-card-agent")).toHaveText(agent);
  }
  await expect(inProject(mainId).locator(".yomni-sidebar-card-leading .conversation-unread-dot")).toBeVisible();
  await expect(inProject(detachedId).locator(".yomni-sidebar-card-leading .conversation-activity.running")).toBeVisible();
  await expect(recent(linkedId).locator(".yomni-sidebar-card-meta")).toContainText("git-demo");
  await expect(recent(folderId).locator(".yomni-sidebar-worktree-label")).toHaveCount(0);
  await expect(recent(folderId).locator(".yomni-sidebar-card-agent")).toHaveCount(0);

  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 1180, 1000);
  await inProject(linkedId).click();
  await expect(inProject(linkedId)).toHaveAttribute("aria-current", "page");
  await page.mouse.move(700, 80);
  await screenshotCards("dark.png");
  const card = inProject(linkedId).locator("..");
  await inProject(linkedId).hover();
  const preview = page.locator('.yomni-tooltip[data-variant="preview"]');
  await expect(preview).toContainText("feat/session-cards");
  await expect(preview).toContainText("sidebar-redesign");
  await expect(preview.locator("time")).toBeVisible();
  await page.keyboard.press("Escape");
  const menu = card.locator(".yomni-menu-trigger");
  await menu.focus();
  await menu.press("Enter");
  await expect(page.getByRole("menuitem", { name: /重命名|Rename/ })).toBeVisible();
  await page.screenshot({ path: join(artifacts, "menu.png"), animations: "disabled", clip: { x: 0, y: 390, width: 475, height: 425 } });
  await page.keyboard.press("Escape");
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  const pin = card.locator(".conversation-pin");
  await pin.click();
  await expect.poll(async () => (await call("workflowQuery", "getSummary", { args: [linkedId] })).pinned).toBe(true);

  await nativeServiceCall(page, "appearance", "setMode", { mode: "light" });
  await resizeNativeWorkbench(app, page, 760, 820);
  const resize = await page.locator(".sidebar-resize-handle").boundingBox();
  await page.mouse.move(resize.x + resize.width / 2, resize.y + resize.height / 2);
  await page.mouse.down();
  await page.mouse.move(resize.x - 52, resize.y + resize.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.mouse.move(600, 80);
  await expect.poll(async () => (await sidebar.boundingBox()).width).toBeLessThan(235);
  await expect(inProject(mainId).locator(".yomni-sidebar-card-agent")).toBeVisible();
  await expect(inProject(linkedId).locator(".yomni-sidebar-worktree-primary")).toBeVisible();
  await expect(inProject(linkedId).locator(".yomni-sidebar-worktree-secondary")).toBeHidden();
  await screenshotCards("light-narrow.png");
  allowFinish.resolve();
  await expect(inProject(detachedId).locator(".conversation-activity.running")).toHaveCount(0);
  await page.reload();
  await expect(recent(linkedId).locator(".yomni-sidebar-card-agent")).toHaveText("Pi");
  await chooseStyle("经典列表");
  await expect(recent(linkedId).locator(".yomni-sidebar-card-content")).toHaveCount(0);

  await recent(legacyId).click();
  await expect(recent(legacyId)).toHaveAttribute("aria-current", "page");
  await editor.fill("继续已有会话");
  await send.click();
  await expect(page.getByText("工作已完成", { exact: true }).last()).toBeVisible();
  await expect(chooser).toBeHidden();

  await page.keyboard.press("Control+n");
  await expect(chooser).toBeVisible();
  await expect(chooser.getByText("不在项目中工作", { exact: true })).toHaveCount(0);
  await page.screenshot({ path: join(artifacts, "choose-project.png"), animations: "disabled" });
  await chooser.getByRole("menuitem", { name: "git-demo" }).press("Enter");
  await expect(chooser).toBeHidden();
  const projectTrigger = page.locator(".composer-project-picker:visible").last();
  await expect(projectTrigger).toContainText("git-demo");
  await projectTrigger.getByRole("button", { name: "对话归属" }).click();
  const projectOptions = page.getByRole("dialog", { name: "对话归属" });
  await expect(projectOptions.getByRole("menuitem", { name: "design-notes" })).toBeVisible();
  await expect(projectOptions.getByText("不在项目中工作", { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(projectOptions).toBeHidden();
  await editor.fill("这条会话必须归到项目");
  await send.click();
  await expect(tree.getByRole("button", { name: "这条会话必须归到项目", exact: true })).toBeVisible();
  await chooseSetting(projectMenu, "整理侧边栏", "合并显示");
  await expect(projectMenu).toBeHidden();
  const recentMenu = sidebar.locator(".conversation-list-heading.has-new-conversation > .yomni-menu-trigger");
  await chooseSetting(recentMenu, "会话样式", "详细卡片");
  await expect(recent(linkedId).locator(".yomni-sidebar-card-agent")).toHaveText("Pi");
  console.log(artifacts);
} catch (error) {
  console.error(`Sidebar card artifacts: ${artifacts}`);
  throw error;
} finally {
  allowFinish.resolve();
  await app.close();
  model.closeAllConnections();
  await new Promise((resolve) => model.close(resolve));
}
