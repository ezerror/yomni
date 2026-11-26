import { _electron as electron, expect } from "@playwright/test";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
  symlink,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { prepareBundledPlugins } from "../../../tools/bundled-plugins.mjs";

const host = resolve((process.env.YOMNI_HOST_WORKSPACE) || "../..", "apps/desktop");
const hostRequire = createRequire(join(host, "package.json"));
const { version } = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);
const root = await mkdtemp(join(tmpdir(), "yomni-project-actions-desktop-"));
const profile = join(root, "profile"),
  workspace = join(root, "workspace"),
  plugins = join(root, "plugins");
await Promise.all([
  mkdir(profile),
  mkdir(workspace),
  mkdir(join(plugins, "project-actions"), { recursive: true }),
]);
const pluginRoot =
  (process.env.YOMNI_TEST_BUNDLED) === "1"
    ? await prepareBundledPlugins(
        ["yomni.project-actions", "yomni.git", "yomni.worktrees", "yomni.terminal"],
        join(root, "bundled"),
      )
    : resolve(host, "../../plugins");
for (const name of ["project-actions", "git", "worktrees", "terminal"]) {
  const target = join(plugins, name);
  if (name === "project-actions") await rm(target, { recursive: true });
  await symlink(join(pluginRoot, name), target, "junction");
}
const git = (args) =>
  execFileSync("git", args, {
    cwd: workspace,
    encoding: "utf8",
    windowsHide: true,
  });
git(["init", "-b", "main"]);
git(["config", "user.name", "Yomni Test"]);
git(["config", "user.email", "test@example.invalid"]);
await writeFile(join(workspace, "sample.txt"), "initial\n");
git(["add", "."]);
git(["commit", "-m", "initial"]);
await writeFile(join(workspace, "sample.txt"), "changed\n");
const linked = join(root, "linked-worktree");
git(["worktree", "add", "-b", "linked-worktree", linked]);
const bootstrap = join(root, "bootstrap.mjs");
await writeFile(
  bootstrap,
  `import { app } from "electron"; app.setPath("userData", process.env.YOMNI_TEST_DATA); await import(${JSON.stringify(pathToFileURL(join(host, "out/main/index.js")).href)});`,
);
const env = {
  ...process.env,
  YOMNI_TEST_DATA: profile,
  YOMNI_DATA_DIR: profile,
  YOMNI_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  executablePath: hostRequire("electron"),
  args: [bootstrap],
  env,
  timeout: 30000,
});
const logs = [];
app.process().stderr.on("data", (chunk) => logs.push(String(chunk)));
let page;

try {
  page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await page.waitForFunction(() => !!window.yomni?.userAccounts);
  if (
    (await page.evaluate(() => window.yomni.userAccounts.session())).setupRequired
  ) {
    await page
      .getByLabel("用户名", { exact: true })
      .fill("project-actions-test");
    await page
      .getByLabel("密码", { exact: true })
      .fill("project-actions-fixture-only");
    await page
      .getByLabel("确认密码", { exact: true })
      .fill("project-actions-fixture-only");
    await page.getByRole("button", { name: "创建并进入", exact: true }).click();
    await expect
      .poll(
        () =>
          app
            .windows()
            .filter((window) => window.url().endsWith("/renderer/index.html"))
            .length,
        { timeout: 30000 },
      )
      .toBeGreaterThan(0);
    page = app
      .windows()
      .find((window) => window.url().endsWith("/renderer/index.html"));
  }
  await expect(page.locator(".composer textarea")).toBeVisible();
  await app.evaluate(({ dialog }, workspace) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [workspace],
    });
    dialog.showMessageBox = async () => ({
      response: 1,
      checkboxChecked: false,
    });
  }, workspace);
  await page.evaluate(() => window.yomni.projects.importDirectory());
  const projectId = (await page.evaluate(() => window.yomni.projects.list()))
    .activeId;
  const sessionId = await page.evaluate(async (projectId) => {
    for (const id of [
      "yomni.project-actions",
      "yomni.terminal",
      "yomni.worktrees",
      "yomni.git",
    ]) {
      const target = id === "yomni.worktrees" ? null : projectId;
      const ticket = await window.yomni.plugins.prepareEnable(id, true);
      if (!ticket.ok) throw Error(JSON.stringify(ticket));
      const enabled = await window.yomni.plugins.setEnabled(
        id,
        true,
        ticket.value.token,
      );
      if (!enabled.ok) throw Error(JSON.stringify(enabled));
    }
    const created = await window.yomni.conversations.create(projectId);
    if (!created.ok) throw Error(JSON.stringify(created));
    await window.yomni.conversations.update(created.value.id, {
      title: "内置项目操作验收",
    });
    return created.value.id;
  }, projectId);
  await page.getByText("内置项目操作验收", { exact: true }).first().click();
  await verify(page, projectId, git, sessionId);
  console.log("PASS: plugin-owned header and composable project actions", root);
} catch (error) {
  console.error(logs.join("\n").slice(-8000));
  console.error(
    await app.evaluate(({ webContents }) =>
      webContents
        .getAllWebContents()
        .map((guest) => ({ id: guest.id, url: guest.getURL() })),
    ),
  );
  if (page) {
    await mkdir("artifacts", { recursive: true });
    await page
      .screenshot({ path: "artifacts/desktop-failure.png" })
      .catch(() => {});
  }
  throw error;
} finally {
  await app.close();
}

async function verify(page, projectId, git, sessionId) {
  const entry = page
    .locator(".plugin-header-slot")
    .getByRole("button", { name: "项目操作", exact: true });
  await expect(entry).toBeVisible({ timeout: 20000 });
  await expect(entry).toHaveText("");
  await expect(entry).toHaveCSS("width", "28px");
  await expect(entry).toHaveCSS("height", "28px");
  await entry.hover();
  await expect(entry).toHaveCSS("border-radius", "50%");
  const hoverBackground = await entry.evaluate((node) => getComputedStyle(node).backgroundColor);
  expect(hoverBackground).not.toBe("rgba(0, 0, 0, 0)");
  await expect(page.locator(".plugin-popover")).toHaveCount(0);
  await entry.click();
  await expect(page.locator(".project-card")).toBeVisible();
  await expect(entry).toHaveAttribute("aria-expanded", "true");
  const workspaces = page.getByRole("button", {
    name: "选择工作区",
    exact: true,
  });
  await expect(workspaces).toBeVisible();
  await workspaces.hover();
  await expect(entry).toHaveCSS("background-color", hoverBackground);
  await expect(
    page.getByRole("button", { name: "选择分支", exact: true }),
  ).toContainText("main");
  await workspaces.click();
  await page
    .getByRole("menuitem", {
      name: "linked-worktree · linked-worktree",
      exact: true,
    })
    .click();
  await expect
    .poll(async () =>
      page.evaluate(
        async ({ projectId, sessionId }) =>
          (await window.yomni.conversations.workspace(projectId, sessionId)).value
            .path,
        { projectId, sessionId },
      ),
    )
    .toBe(linked);
  await expect(entry).toHaveAttribute("aria-expanded", "false");
  await entry.click();
  await expect(workspaces).toContainText("linked-worktree");
  await workspaces.click();
  await page.getByRole("menuitem", { name: "当前目录", exact: true }).click();
  await expect(entry).toHaveAttribute("aria-expanded", "false");
  await entry.click();
  await expect(workspaces).not.toContainText("linked-worktree");
  await workspaces.click();
  await expect(page.locator(".project-card")).toBeVisible();
  await page.screenshot({ path: "artifacts/workspace-menu.png" });
  await page.getByRole("menuitem", { name: "新建工作树", exact: true }).click();
  await expect(workspaces).toContainText("新建工作树");
  await workspaces.click();
  await page.getByRole("menuitem", { name: "当前目录", exact: true }).click();
  if (!(await page.locator(".project-card").count())) await entry.click();
  await expect(workspaces).not.toContainText("新建工作树");
  await page.getByRole("button", { name: "添加项目脚本", exact: true }).click();
  const scriptDialog = page.getByRole("dialog", {
    name: "添加项目脚本",
    exact: true,
  });
  await expect(scriptDialog).toBeVisible();
  await scriptDialog.getByLabel("脚本名称", { exact: true }).fill("测试命令");
  await scriptDialog
    .getByLabel("脚本命令", { exact: true })
    .fill("echo YOMNI_BUILTIN_ACTIONS_OK");
  await scriptDialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(scriptDialog).toHaveCount(0, { timeout: 20000 });
  await page.getByRole("button", { name: "测试命令", exact: true }).click();
  await expect(page.locator(".xterm").first()).toBeVisible({ timeout: 20000 });
  await expect(
    page.getByRole("button", { name: "选择分支", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "选择项目脚本", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "添加项目脚本", exact: true })
    .click();
  await expect(scriptDialog).toBeVisible();
  await scriptDialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.locator(".project-card")).toBeVisible();
  const changes = page.getByRole("button", { name: /^变更/ });
  await expect(changes).toBeVisible();
  await changes.click();
  await expect(page.locator(".review-root")).toBeVisible({ timeout: 30000 });
  await mkdir("artifacts", { recursive: true });
  await expect(workspaces).toBeVisible();
  await page.screenshot({ path: "artifacts/builtin-light.png" });
  await page.evaluate(() =>
    localStorage.setItem(
      "yomni.theme",
      JSON.stringify({
        ...JSON.parse(localStorage.getItem("yomni.theme") || "{}"),
        mode: "dark",
      }),
    ),
  );
  await app.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = "dark";
  });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
    document.documentElement.style.colorScheme = "dark";
    window.dispatchEvent(new Event("yomni.theme-change"));
  });
  await expect(
    page.locator(".plugin-header-slot [data-theme=dark]"),
  ).toBeVisible();
  await page.screenshot({ path: "artifacts/builtin-dark.png" });
  await page.evaluate(() =>
    localStorage.setItem(
      "yomni.theme",
      JSON.stringify({
        ...JSON.parse(localStorage.getItem("yomni.theme") || "{}"),
        mode: "light",
      }),
    ),
  );
  await app.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = "light";
  });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
    document.documentElement.style.colorScheme = "light";
    window.dispatchEvent(new Event("yomni.theme-change"));
  });
  await page.getByRole("button", { name: "提交改动", exact: true }).click();
  const commitDialog = page.getByRole("dialog", {
    name: "提交改动",
    exact: true,
  });
  await expect(commitDialog).toBeVisible();
  await commitDialog
    .getByLabel("提交说明", { exact: true })
    .fill("builtin project actions acceptance");
  await commitDialog
    .getByRole("switch", { name: "包含全部改动", exact: true })
    .click();
  await commitDialog.getByRole("button", { name: "提交", exact: true }).click();
  await expect
    .poll(() => git(["log", "-1", "--format=%s"]).trim(), { timeout: 20000 })
    .toBe("builtin project actions acceptance");
  await expect(commitDialog).toHaveCount(0);
  await page.evaluate(async (projectId) => {
    const result = await window.yomni.plugins.setEnabled("yomni.git", false);
    if (!result.ok) throw Error(JSON.stringify(result));
  }, projectId);
  await expect(changes).toHaveCount(0);
  await page.evaluate(async () => {
    const result = await window.yomni.plugins.setEnabled("yomni.worktrees", false);
    if (!result.ok) throw Error(JSON.stringify(result));
  });
  await expect(workspaces).toHaveCount(0);
  await expect(page.locator(".project-card")).toBeVisible();
  await entry.click();
  await expect(page.locator(".project-card")).toHaveCount(0);
  assert.equal(git(["status", "--porcelain"]).trim(), "");
}
