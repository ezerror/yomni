import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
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
  await call("projectOperations", "importDirectory", { path: repo, displayName: "git-demo" });
  await call("projectOperations", "importDirectory", { path: folder, displayName: "design-notes" });
  const { items } = await call("projects", "list");
  const gitProject = items.find(({ name }) => name === "git-demo");
  const folderProject = items.find(({ name }) => name === "design-notes");
  const create = async (projectId, title, path) => {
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
    return session.id;
  };
  const mainId = await create(gitProject.id, "整理项目启动流程");
  const detachedId = await create(gitProject.id, "复核上一次发布的改动", detached);
  const linkedId = await create(gitProject.id, "调整左侧会话卡片和工作树信息展示", linked);
  const folderId = await create(folderProject.id, "整理设计参考资料");
  await page.evaluate(() => {
    localStorage.setItem("yomni.locale", "zh-CN");
    localStorage.setItem("yomni.sidebar.width", "272");
  });
  await page.reload();
  await expect(sidebar).toBeVisible();
  const tree = sidebar.locator(`.project-tree[data-project-id="${gitProject.id}"]`);
  const recent = (id) => sidebar.locator(`[data-sidebar-session="${id}"]:visible`).last();
  const inProject = (id) => tree.locator(`[data-sidebar-session="${id}"]`);
  if (!await inProject(mainId).isVisible()) await tree.locator(".project-select").click();

  await expect(inProject(mainId).locator(".yomni-sidebar-worktree-label")).toHaveText("main");
  await expect(inProject(detachedId).locator(".yomni-sidebar-worktree-label")).toContainText(shortHead);
  await expect(inProject(linkedId).locator(".yomni-sidebar-worktree-primary")).toHaveText("feat/session-cards");
  await expect(inProject(linkedId).locator(".yomni-sidebar-worktree-secondary")).toBeVisible();
  await expect(recent(linkedId).locator(".yomni-sidebar-card-meta")).toContainText("git-demo");
  await expect(recent(folderId).locator(".yomni-sidebar-worktree-label")).toHaveCount(0);
  await expect(recent(folderId).locator("time")).toBeVisible();

  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 1180, 1000);
  await inProject(linkedId).click();
  await expect(inProject(linkedId)).toHaveAttribute("aria-current", "page");
  await page.mouse.move(700, 80);
  await screenshotCards("dark.png");
  const card = inProject(linkedId).locator("..");
  await inProject(linkedId).hover();
  await expect(page.locator('.yomni-tooltip[data-variant="preview"]')).toContainText("feat/session-cards");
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
  await expect(inProject(mainId).locator("time")).toBeVisible();
  await expect(inProject(linkedId).locator(".yomni-sidebar-worktree-primary")).toBeVisible();
  await expect(inProject(linkedId).locator(".yomni-sidebar-worktree-secondary")).toBeHidden();
  await screenshotCards("light-narrow.png");
  console.log(artifacts);
} catch (error) {
  console.error(`Sidebar card artifacts: ${artifacts}`);
  throw error;
} finally {
  await app.close();
}
