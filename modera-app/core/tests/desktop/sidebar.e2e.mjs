import { _electron as electron, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "modera-sidebar-"));
const artifacts = resolve("artifacts/desktop", `sidebar-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
await mkdir(join(data, "plugins"));
const projects = [
  ["default", "Default"],
  ["files", "用来测试的文件夹"],
  ["modera", "modera"],
  ["research", "研究资料"],
  ["images", "图片素材"],
].map(([id, name]) => ({
  id,
  name,
  path: join(data, id),
  source: id === "default" ? "builtin" : "local",
}));
for (const project of projects) await mkdir(project.path);
await writeFile(
  join(data, "projects.json"),
  JSON.stringify({ activeId: "independent", items: projects }),
);
const records = [];
function conversation(projectId, title, options = {}) {
  const updatedAt = new Date(
    Date.now() - records.length * 60_000,
  ).toISOString();
  const record = {
    id: randomUUID(),
    projectId,
    title,
    createdAt: updatedAt,
    updatedAt,
    messages: [
      { id: randomUUID(), role: "user", content: title, createdAt: updatedAt },
    ],
    ...options,
  };
  records.push(record);
  return record;
}
const pinned = conversation("files", "文件工具能力确认", { pinned: true });
const running = conversation("files", "创建猫咪头像");
conversation("modera", "整理图片素材");
for (let index = 0; index < 23; index++)
  conversation("files", `文件读取测试 ${index + 1}`);
conversation("files", "已完成的文件整理", { archived: true });
conversation("files", "隐藏的工具诊断", { hidden: true });
conversation("independent", "独立对话记录");
await mkdir(join(data, "sessions", "conversations"), { recursive: true });
for (const record of records)
  await writeFile(
    join(data, "sessions", "conversations", `${record.id}.json`),
    JSON.stringify(record),
  );
await writeFile(
  join(data, "sessions", "index.json"),
  JSON.stringify(records.map(({ messages, createdAt, ...summary }) => summary)),
);
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  MODERA_PLUGINS_DIR: join(data, "plugins"),
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
let page;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForFunction(() => Boolean(window.modera));
  await page.evaluate(async () => {
    localStorage.setItem("modera.theme", JSON.stringify({ mode: "dark" }));
    localStorage.setItem("modera.locale", "zh-CN");
    await window.modera.models.saveProfile({
      name: "Sidebar fixture",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:1/v1",
      defaultModel: "fixture",
      models: ["fixture"],
    });
  });
  await page.reload();
  const sidebar = page.locator(".app-sidebar");
  const recent = sidebar.getByRole("button", { name: "最近对话", exact: true });
  const newChat = sidebar.getByRole("button", { name: "新对话", exact: true });
  const heading = sidebar.locator(".conversation-list-heading h2");
  const more = sidebar.getByRole("button", {
    name: "对话列表更多操作",
    exact: true,
  });
  await expect(recent).toHaveAttribute("aria-current", "page");
  await expect(heading).toHaveText("最近对话");
  await expect(sidebar.locator(".conversation-scope-trigger")).toHaveCount(0);
  await expect(sidebar.locator(".project-select")).toHaveCount(3);
  await expect(sidebar.locator(".conversation-row")).toHaveCount(21);
  await expect(newChat).toHaveAttribute("title", "新对话归属：独立对话");
  await expect(
    sidebar.getByRole("button", { name: "多选", exact: true }),
  ).toHaveCount(0);
  await expect(sidebar.locator(".conversation-project-tag").first()).toHaveText(
    "用来测试的文件夹",
  );
  await app.evaluate(
    ({ BrowserWindow }, event) => {
      BrowserWindow.getAllWindows()[0].webContents.send("runs:event", event);
    },
    {
      type: "run.started",
      sessionId: running.id,
      runId: randomUUID(),
      eventSequence: 1,
    },
  );
  await expect(
    sidebar.locator(".conversation-activity-label.running"),
  ).toHaveText("运行中");
  await page.screenshot({ path: join(artifacts, "recent-dark.png") });
  await sidebar
    .getByRole("button", { name: "查看更多对话…", exact: true })
    .click();
  await expect(sidebar.locator(".conversation-row")).toHaveCount(27);
  await sidebar
    .getByRole("button", { name: "查看全部项目…", exact: true })
    .click();
  await expect(sidebar.locator(".project-select")).toHaveCount(5);
  await sidebar.getByRole("button", { name: "图片素材", exact: true }).click();
  await expect(heading).toHaveText("图片素材");
  await sidebar.getByRole("button", { name: "收起项目", exact: true }).click();
  await expect(sidebar.locator(".project-select")).toHaveCount(3);
  await expect(
    sidebar.getByRole("button", { name: "图片素材", exact: true }),
  ).toHaveAttribute("aria-current", "true");
  await sidebar
    .getByRole("button", { name: "用来测试的文件夹", exact: true })
    .click();
  await expect(heading).toHaveText("用来测试的文件夹");
  await expect(sidebar.locator(".conversation-list-heading p")).toHaveText(
    "该项目中的对话",
  );
  await expect(sidebar.locator(".conversation-project-tag")).toHaveCount(0);
  await expect(newChat).toHaveAttribute(
    "title",
    "新对话归属：用来测试的文件夹",
  );
  await sidebar.getByRole("button", { name: "搜索对话", exact: true }).click();
  await page
    .getByRole("combobox", { name: "搜索对话或运行命令…" })
    .fill("文件读取测试 23");
  await page.getByRole("option", { name: /文件读取测试 23/ }).click();
  await expect(sidebar.locator(".conversation-row.active")).toContainText(
    "文件读取测试 23",
  );
  await expect(sidebar.locator(".conversation-row.active")).toBeInViewport();
  await expect(sidebar.locator(".conversation-row")).toHaveCount(25);
  await newChat.click();
  await expect(sidebar.locator(".conversation-row")).toHaveCount(21);
  await sidebar.getByRole("button", { name: "搜索对话", exact: true }).click();
  await page
    .getByRole("combobox", { name: "搜索对话或运行命令…" })
    .fill("整理图片素材");
  await page.getByRole("option", { name: /整理图片素材/ }).click();
  await expect(heading).toHaveText("modera");
  await expect(sidebar.locator(".project-row.active")).toContainText("modera");
  await sidebar
    .getByRole("button", { name: "用来测试的文件夹", exact: true })
    .click();
  await expect(heading).toHaveText("用来测试的文件夹");
  await more.click();
  await expect(
    page.getByRole("menuitem", { name: "多选", exact: true }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page
        .getByRole("menu", { name: "对话列表更多操作", exact: true })
        .evaluate((node) => getComputedStyle(node.parentElement).clipPath),
    )
    .toBe("none");
  await page.screenshot({ path: join(artifacts, "project-menu-dark.png") });
  await page
    .getByRole("menuitem", { name: "查看归档会话", exact: true })
    .click();
  await expect(sidebar.locator(".conversation-list-heading p")).toHaveText(
    "已归档",
  );
  await expect(sidebar.locator(".conversation-row")).toHaveCount(1);
  await sidebar
    .getByRole("button", { name: "返回普通会话", exact: true })
    .click();
  await more.click();
  await page
    .getByRole("menuitem", { name: "查看隐藏会话", exact: true })
    .click();
  await expect(sidebar.locator(".conversation-list-heading p")).toHaveText(
    "隐藏会话",
  );
  await expect(sidebar.locator(".conversation-row")).toHaveCount(1);
  await newChat.click();
  await expect(sidebar.locator(".conversation-list-heading p")).toHaveText(
    "该项目中的对话",
  );
  await recent.click();
  await expect(sidebar.locator(".conversation-row")).toHaveCount(21);
  await expect(sidebar.locator(".conversation-list-heading p")).toHaveCount(0);
  await more.click();
  await page.getByRole("menuitem", { name: "多选", exact: true }).click();
  await sidebar
    .getByRole("checkbox", { name: "全选 / 取消全选", exact: true })
    .check();
  await expect(sidebar.locator(".conversation-batch-toolbar")).toContainText(
    "已选 21",
  );
  await sidebar.getByRole("button", { name: "归档", exact: true }).click();
  await expect(sidebar.locator(".conversation-batch-toolbar")).toContainText(
    "已选 0",
  );
  const archived = await page.evaluate(() =>
    window.modera.conversations.list("files"),
  );
  assert.equal(archived.value.filter((item) => item.archived).length, 21);
  await sidebar.getByRole("button", { name: "退出多选", exact: true }).click();
  await more.click();
  await page
    .getByRole("menuitem", { name: "查看归档会话", exact: true })
    .click();
  await sidebar
    .locator(".conversation")
    .filter({ hasText: pinned.title })
    .click();
  await newChat.click();
  await expect(heading).toHaveText("最近对话");
  await expect(page.locator(".composer-project-trigger")).toHaveText(
    "选择项目",
  );
  assert.equal(
    (await page.evaluate(() => window.modera.projects.list())).activeId,
    "independent",
  );
  // Stub only execution, while exercising production draft creation, project IPC and submission.
  await app.evaluate(({ ipcMain }, runId) => {
    globalThis.__sidebarSubmissions = [];
    ipcMain.removeHandler("runs:start");
    ipcMain.handle("runs:start", (_event, input) => {
      globalThis.__sidebarSubmissions.push(input);
      return { ok: true, value: { runId } };
    });
  }, randomUUID());
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("独立新对话归属测试");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect
    .poll(() => app.evaluate(() => globalThis.__sidebarSubmissions.length))
    .toBe(1);
  let submitted = await app.evaluate(() => globalThis.__sidebarSubmissions[0]);
  assert.equal(submitted.projectId, "independent");
  assert.equal(
    (
      await page.evaluate(
        (id) => window.modera.conversations.get(id),
        submitted.sessionId,
      )
    ).value.projectId,
    "independent",
  );
  await sidebar
    .getByRole("button", { name: "用来测试的文件夹", exact: true })
    .click();
  await newChat.click();
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("项目新对话归属测试");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect
    .poll(() => app.evaluate(() => globalThis.__sidebarSubmissions.length))
    .toBe(2);
  submitted = await app.evaluate(() => globalThis.__sidebarSubmissions[1]);
  assert.equal(submitted.projectId, "files");
  assert.equal(
    (
      await page.evaluate(
        (id) => window.modera.conversations.get(id),
        submitted.sessionId,
      )
    ).value.projectId,
    "files",
  );
  await sidebar.getByRole("button", { name: "搜索对话", exact: true }).click();
  await expect(
    page.getByRole("combobox", { name: "搜索对话或运行命令…" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await sidebar.getByRole("button", { name: "打开设置", exact: true }).click();
  await page.getByRole("button", { name: "主题设置", exact: true }).click();
  await page.getByRole("tab", { name: "浅色", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.getByRole("button", { name: "返回对话", exact: true }).click();
  await page.screenshot({ path: join(artifacts, "project-light.png") });
  for (const size of [
    { width: 1100, height: 650 },
    { width: 900, height: 600 },
  ]) {
    await app.evaluate(
      ({ BrowserWindow }, value) =>
        BrowserWindow.getAllWindows()[0].setContentSize(
          value.width,
          value.height,
        ),
      size,
    );
    await expect(
      sidebar.getByRole("button", { name: "打开设置", exact: true }),
    ).toBeInViewport();
    const bounds = await sidebar.evaluate((node) => {
      const list = node
        .querySelector(".conversation-list")
        .getBoundingClientRect();
      const footer = node
        .querySelector(".mu-animated-sidebar-footer")
        .getBoundingClientRect();
      return {
        listHeight: list.height,
        listBottom: list.bottom,
        footerTop: footer.top,
      };
    });
    assert.ok(
      bounds.listHeight >= 80 && bounds.listBottom <= bounds.footerTop,
      JSON.stringify(bounds),
    );
  }
  await page.screenshot({ path: join(artifacts, "compact-window-light.png") });
  await sidebar.getByRole("button", { name: "收起侧栏", exact: true }).click();
  await expect(sidebar).not.toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("modera:toggle-sidebar")),
  );
  await expect(sidebar).toBeVisible();
  await sidebar.getByRole("button", { name: "打开设置", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "通用设置", exact: true }),
  ).toBeVisible();
  assert.deepEqual(errors, []);
  console.log(
    "PASS: recent/project navigation, project expansion, history paging, menus, archive/hidden return, batch archive, new-chat ownership, search, themes, compact window and footer/collapse.",
  );
} catch (error) {
  await writeFile(join(artifacts, "failure.txt"), String(error.stack ?? error));
  await page
    ?.screenshot({ path: join(artifacts, "failure.png") })
    .catch(() => {});
  throw error;
} finally {
  await app?.close();
  console.log(`Sidebar evidence: ${artifacts}`);
}
