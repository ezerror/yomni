import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, readFile, copyFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, extname } from "node:path";
import { chromium, expect } from "@playwright/test";
import { simpleGit } from "simple-git";

// Real packaged backend and frontend; only the host bridge is simulated.
const root = await mkdtemp(join(tmpdir(), "pal-worktrees-ui-"));
const repo = join(root, "repo");
await mkdir(repo);
await writeFile(join(repo, "sample.txt"), "base\n");
const git = simpleGit(repo);
await git.init();
await git.addConfig("user.name", "Integration");
await git.addConfig("user.email", "test@example.invalid");
await git.add("."); await git.commit("fixture"); await git.branch(["alternative"]);
await copyFile("dist/index.cjs", join(root, "plugin.cjs"));
const { activate } = createRequire(import.meta.url)(join(root, "plugin.cjs"));
const controller = new AbortController();
const context = { workspacePath: repo, projectId: "fixture", signal: controller.signal };
const tasks = new Set();
let page, copied, confirmations = 0, allowRemove = false, mode = "light";
const notifications = [];
const contribution = await activate({
  storagePath: join(root, "state"), userDataPath: join(root, "profile"), signal: controller.signal,
  services: { workspaceBindings: { call: async (method, input) => method === "snapshot"
    ? { usage: input.paths.map(path => ({ path, sessions: [], busy: false })) }
    : undefined } },
  config: { read: async () => ({ values: { workers: "1" } }) },
  invalidateUi: () => { void page?.evaluate(() => globalThis.testChanged?.()).catch(() => {}); },
  runBackground: (_context, run) => {
    const promise = Promise.resolve().then(() => run(controller.signal));
    tasks.add(promise); void promise.finally(() => tasks.delete(promise));
  },
  public: () => ({ toast: { show: async value => notifications.push(value) }, dialog: { confirm: async () => { confirmations++; return allowRemove; } } }),
  command: () => ({ execute: async (id, input) => { assert.equal(id, "pal.clipboard.write"); copied = input.text; } }),
});
assert.equal(contribution.tools.length, 5);
assert.equal(contribution.commands.length, 5);
const surface = contribution.ui.find(item => item.id === "pal.worktrees.panel");
assert.ok(surface);
const snapshot = async () => ({ view: await surface.render({}, context), theme: { mode, colors: {} } });
const server = createServer(async (req, res) => {
  try {
    const file = resolve("dist/ui", req.url === "/" ? "index.html" : `.${req.url}`);
    assert.ok(file.startsWith(resolve("dist/ui") + "/") || file.startsWith(resolve("dist/ui") + "\\"));
    res.setHeader("Content-Type", ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css" })[extname(file)] ?? "application/octet-stream");
    res.end(await readFile(file));
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch({ channel: "msedge", headless: true });
  page = await browser.newPage({ viewport: { width: 860, height: 760 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.exposeFunction("testSnapshot", snapshot);
  await page.exposeFunction("testAction", async (id, value) => { await surface.act({ id, value }, context); return snapshot(); });
  await page.addInitScript(() => {
    globalThis.palPlugin = {
      ready: async () => {}, snapshot: () => globalThis.testSnapshot(), action: (id, value) => globalThis.testAction(id, value),
      onChanged: fn => { globalThis.testChanged = fn; return () => { globalThis.testChanged = undefined; }; },
      onThemeChanged: fn => { globalThis.testTheme = fn; return () => {}; },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await expect(page.getByText("主工作区", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await page.getByRole("textbox", { name: "名称", exact: true }).fill("界面测试");
  await page.getByRole("combobox", { name: "检出方式" }).click();
  await page.getByRole("option", { name: "延迟检出" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "创建", exact: true }).click();
  const row = page.locator("article").filter({ has: page.getByRole("heading", { name: "界面测试", exact: true }) });
  await expect(row.getByText("待检出", { exact: true })).toBeVisible({ timeout: 30000 });
  await row.getByRole("button", { name: "复制路径" }).click();
  await expect.poll(() => copied).toBeTruthy();
  assert.equal(resolve(dirname(dirname(copied))), join(root, "profile", "worktrees"));
  assert.equal(basename(copied), "repo");
  await assert.rejects(readFile(join(copied, "sample.txt")), { code: "ENOENT" });
  await row.getByRole("button", { name: "检出文件" }).click();
  await expect(row.getByText("已检出", { exact: true })).toBeVisible({ timeout: 30000 });
  await row.getByRole("button", { name: "切换分支" }).click();
  await page.getByRole("combobox", { name: "分支或提交", exact: true }).fill("alternative");
  await page.getByRole("dialog").getByRole("button", { name: "检出", exact: true }).click();
  await expect(row.getByText("alternative", { exact: true })).toBeVisible({ timeout: 30000 });
  await writeFile(join(copied, "precious.txt"), "user data");
  await row.getByRole("button", { name: "移除", exact: true }).click();
  await expect.poll(() => confirmations).toBe(1);
  await expect(row).toBeVisible();
  allowRemove = true;
  await row.getByRole("button", { name: "移除", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("先备份", { timeout: 30000 });
  assert.equal(await readFile(join(copied, "precious.txt"), "utf8"), "user data");
  await mkdir("artifacts", { recursive: true });
  await page.screenshot({ path: "artifacts/panel-light.png", fullPage: true });
  mode = "dark";
  await page.evaluate(() => globalThis.testTheme({ mode: "dark", colors: {} }));
  await page.screenshot({ path: "artifacts/panel-dark.png", fullPage: true });
  await rm(join(copied, "precious.txt"));
  await row.getByRole("button", { name: "移除", exact: true }).click();
  await expect(row).toHaveCount(0, { timeout: 30000 });
  assert.equal((await git.status()).isClean(), true);
  assert.deepEqual(errors, []);
  console.log("PASS: standalone bundle, commands/tools registration, deferred create/materialize, branch checkout, copy, removal confirmation, dirty removal protection, light/dark bridge rendering, no browser errors.");
} finally {
  controller.abort(); await Promise.allSettled([...tasks]);
  await browser?.close(); await new Promise(resolve => server.close(resolve));
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
