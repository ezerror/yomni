import { _electron as electron, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "yomni-chat-shell-"));
const artifacts = resolve(
  "artifacts/desktop",
  "sidebar-interactions-" + Date.now(),
);
await mkdir(artifacts, { recursive: true });
await mkdir(join(data, "plugins"));
await mkdir(join(data, "project"));
const id = randomUUID();
const now = new Date().toISOString();
const message = (id, role, content) => ({ id, role, content, createdAt: now });
const record = {
  id,
  projectId: "default",
  title: "消息操作回归",
  createdAt: now,
  updatedAt: now,
  messages: [
    message("u1", "user", "第一轮问题"),
    message("a1", "assistant", "第一轮回答"),
    message("u2", "user", "最后一轮问题"),
    message("a2", "assistant", "最后一轮回答"),
  ],
};
await writeFile(
  join(data, "projects.json"),
  JSON.stringify({
    activeId: "default",
    items: [
      {
        id: "default",
        name: "测试项目",
        path: join(data, "project"),
        source: "builtin",
      },
    ],
  }),
);
const extra = [1, 2, 3].map((index) => ({
  ...record,
  id: randomUUID(),
  title: `会话 ${index}`,
  projectId: index === 3 ? "independent" : "default",
  messages: [],
  updatedAt: new Date(Date.now() - index * 1000).toISOString(),
}));
await mkdir(join(data, "sessions", "conversations"), { recursive: true });
await writeFile(
  join(data, "sessions", "index.json"),
  JSON.stringify([record, ...extra]),
);
await writeFile(
  join(data, "sessions", "conversations", id + ".json"),
  JSON.stringify(record),
);
for (const entry of extra)
  await writeFile(
    join(data, "sessions", "conversations", entry.id + ".json"),
    JSON.stringify(entry),
  );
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
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.evaluate(async () => {
    localStorage.setItem("yomni.locale", "zh-CN");
    await window.yomni.models.saveProfile({
      name: "Chat shell fixture",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:1/v1",
      defaultModel: "fixture",
      models: ["fixture"],
    });
  });
  await page.reload();

  await page
    .locator(".conversation-row")
    .filter({ hasText: "消息操作回归" })
    .first()
    .locator(".conversation")
    .click();
  const row = (title) =>
    page
      .locator(".project-conversations .conversation-row")
      .filter({ has: page.getByRole("button", { name: title, exact: true }) });
  const openMenu = async (target) => {
    await target.click({ button: "right" });
    await expect(page.getByRole("menu")).toBeVisible();
    await expect(page.locator(".yomni-popover-morph.yomni-menu-context")).toHaveCSS(
      "opacity",
      "1",
    );
  };
  await row("消息操作回归")
    .getByRole("button", { name: "消息操作回归", exact: true })
    .click();
  await openMenu(row("消息操作回归"));
  await expect(
    page.getByRole("menuitem", { name: "隐藏会话", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("menuitem", { name: "删除会话", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("menuitem", { name: "标记为未读", exact: true }).click();
  await page.locator(".topbar").hover();
  await page.evaluate(() => document.activeElement?.blur());
  await expect(
    row("消息操作回归").locator(".conversation-unread-marker"),
  ).toBeVisible();
  await expect(page.locator(".activity-unread-dot")).toBeVisible();
  await expect(page.locator(".activity-unread-dot")).toHaveCSS(
    "background-color",
    "rgb(239, 102, 36)",
  );
  await expect(page.locator(".activity-unread-dot")).toHaveCSS(
    "box-shadow",
    "none",
  );
  const statusGeometry = await row("消息操作回归").evaluate((element) => {
    const row = element.getBoundingClientRect();
    const status = element
      .querySelector(".sidebar-row-status")
      .getBoundingClientRect();
    const title = element.querySelector(".conversation-row-title");
    return {
      right: row.right - status.right,
      titleGap: status.left - title.getBoundingClientRect().right,
      mask: getComputedStyle(title.firstElementChild).maskImage,
      width: parseFloat(
        element.style.getPropertyValue("--sidebar-status-width"),
      ),
    };
  });
  assert.ok(Math.abs(statusGeometry.right - 5) < 1);
  assert.ok(statusGeometry.width > 0);
  assert.ok(statusGeometry.titleGap >= 3);
  assert.equal(statusGeometry.mask, "none");
  await row("消息操作回归").hover();
  await expect(
    row("消息操作回归").locator(".conversation-unread-marker"),
  ).toHaveCSS("visibility", "hidden");
  await page.screenshot({ path: join(artifacts, "unread-hover.png") });
  await openMenu(row("消息操作回归"));
  await page.getByRole("menuitem", { name: "标记为已读", exact: true }).click();
  await expect(
    row("消息操作回归").locator(".conversation-unread-marker"),
  ).toHaveCount(0);
  await app.evaluate(({ BrowserWindow }, sessionId) => {
    BrowserWindow.getAllWindows()
      .find((window) => window.webContents.getURL().includes("/index.html"))
      .webContents.send("runs:event", {
        type: "run.completed",
        sessionId,
        runId: "unread-fixture",
        eventSequence: 1,
      });
  }, extra[0].id);
  await expect(
    row("会话 1").locator(".conversation-unread-marker"),
  ).toBeVisible();
  await expect(page.locator(".notification-entry:visible")).toHaveCount(1);
  const messageButton = page.locator(".notification-entry:visible");
  const messageButtonColors = await messageButton.evaluate((element) => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, color: style.color };
  });
  await messageButton.hover();
  await page.waitForTimeout(500);
  assert.deepEqual(
    await messageButton.evaluate((element) => {
      const style = getComputedStyle(element);
      return { background: style.backgroundColor, color: style.color };
    }),
    messageButtonColors,
  );
  const overlayVisible = () =>
    app.evaluate(({ BrowserWindow }) => {
      const main = BrowserWindow.getAllWindows().find((window) =>
        window.webContents.getURL().includes("/index.html"),
      );
      return main.contentView.children.some(
        (view) =>
          view.webContents?.getURL().endsWith("#notification-overlay") &&
          view.getVisible(),
      );
    });
  assert.equal(
    await overlayVisible(),
    false,
    "hover must not open notifications",
  );
  await messageButton.click();
  await expect.poll(overlayVisible).toBe(true);
  await page.evaluate(() => window.yomni.notifications.center(false));
  await expect.poll(overlayVisible).toBe(false);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(page.locator(".notification-entry:visible")).toHaveCount(1);
  await expect(page.locator(".activity-bar .notification-entry")).toBeVisible();
  await expect(page.locator(".app-sidebar .notification-entry")).toHaveCount(0);
  const railButton = page.locator(".activity-bar .notification-entry");
  const railColors = await railButton.evaluate((element) => ({
    background: getComputedStyle(element).backgroundColor,
    color: getComputedStyle(element).color,
  }));
  await railButton.hover();
  await page.waitForTimeout(400);
  assert.deepEqual(
    await railButton.evaluate((element) => ({
      background: getComputedStyle(element).backgroundColor,
      color: getComputedStyle(element).color,
    })),
    railColors,
  );
  assert.equal(await overlayVisible(), false);
  await page.getByRole("button", { name: "主页", exact: true }).click();
  await expect(page.locator(".notification-entry:visible")).toHaveCount(1);

  await page.screenshot({ path: join(artifacts, "accent-indicators.png") });

  const project = page
    .locator(".project-select")
    .filter({ hasText: "测试项目" });
  await project.click();
  await page.mouse.move(900, 200);
  await expect(page.locator(".project-unread-marker")).toBeVisible();
  await page
    .locator(".project-picker .yomni-animated-sidebar-group-label")
    .click();
  await expect(page.locator(".project-picker")).toHaveAttribute(
    "data-unread-collapsed",
    "true",
  );
  await expect(
    page.locator(".project-picker > .yomni-animated-sidebar-group-items"),
  ).toHaveCount(0);
  await page.mouse.move(900, 200);
  await page.screenshot({ path: join(artifacts, "unread-collapsed.png") });
  await page
    .locator(".project-picker .yomni-animated-sidebar-group-label")
    .click();
  await project.click();
  await row("会话 1")
    .getByRole("button", { name: "会话 1", exact: true })
    .click();
  await expect(page.locator(".activity-unread-dot")).toHaveCount(0);
  await app.evaluate(({ BrowserWindow }, sessionId) => {
    BrowserWindow.getAllWindows()
      .find((window) => window.webContents.getURL().includes("/index.html"))
      .webContents.send("runs:event", {
        type: "run.input.wait",
        sessionId,
        runId: "attention-fixture",
        toolCallId: "question",
        waiting: true,
        eventSequence: 1,
      });
  }, extra[0].id);
  await expect(
    page
      .locator(".project-conversations .conversation-row")
      .filter({ hasText: "会话 1" })
      .locator(".conversation-activity.waiting"),
  ).toBeVisible();
  await project.click();
  await page.mouse.move(900, 200);
  await expect(page.locator(".project-unread-marker")).toBeVisible();
  await page
    .locator(".project-picker .yomni-animated-sidebar-group-label")
    .click();
  await expect(page.locator(".project-picker")).toHaveAttribute(
    "data-unread-collapsed",
    "true",
  );
  await page
    .locator(".project-picker .yomni-animated-sidebar-group-label")
    .click();
  await project.click();
  await app.evaluate(({ BrowserWindow }, sessionId) => {
    BrowserWindow.getAllWindows()
      .find((window) => window.webContents.getURL().includes("/index.html"))
      .webContents.send("runs:event", {
        type: "run.cancelled",
        sessionId,
        runId: "attention-fixture",
        eventSequence: 2,
      });
  }, extra[0].id);

  for (const type of ["run.started", "run.failed"]) {
    await app.evaluate(
      ({ BrowserWindow }, { sessionId, type }) => {
        BrowserWindow.getAllWindows()
          .find((window) => window.webContents.getURL().includes("/index.html"))
          .webContents.send("runs:event", {
            type,
            sessionId,
            runId: "aggregate-fixture",
            eventSequence: 3,
          });
      },
      { sessionId: extra[0].id, type },
    );
    await project.click();
    await page.mouse.move(900, 200);
    await expect(page.locator(".project-unread-marker")).toBeVisible();
    await page
      .locator(".project-picker .yomni-animated-sidebar-group-label")
      .click();
    await expect(page.locator(".project-picker")).toHaveAttribute(
      "data-unread-collapsed",
      "true",
    );
    await page
      .locator(".project-picker .yomni-animated-sidebar-group-label")
      .click();
    await project.click();
  }
  await app.evaluate(({ BrowserWindow }, sessionId) => {
    BrowserWindow.getAllWindows()
      .find((window) => window.webContents.getURL().includes("/index.html"))
      .webContents.send("runs:event", {
        type: "run.cancelled",
        sessionId,
        runId: "aggregate-fixture",
        eventSequence: 4,
      });
  }, extra[0].id);
  await row("消息操作回归")
    .getByRole("button", { name: "消息操作回归", exact: true })
    .click();
  await row("会话 2")
    .getByRole("button", { name: "会话 2", exact: true })
    .click({ modifiers: ["Shift"] });
  await expect(
    page.locator(".project-conversations .conversation-row.selected"),
  ).toHaveCount(3);
  await openMenu(row("会话 2"));
  await expect(
    page.getByRole("menuitem", { name: "重命名", exact: true }),
  ).toHaveCount(0);
  await page.screenshot({ path: join(artifacts, "batch-menu.png") });
  await page.getByRole("menuitem", { name: "标记为未读", exact: true }).click();
  await expect(
    page.locator(".project-conversations .conversation-unread-marker"),
  ).toHaveCount(3);
  await page.reload();
  await expect(page.locator(".activity-unread-dot")).toBeVisible();
  const recent = page
    .locator(".app-sidebar-work-scroll > .yomni-chat-sidebar-section")
    .last();
  await recent
    .locator(".conversation-row")
    .filter({ hasText: "会话 1" })
    .locator(".conversation")
    .click();
  await recent
    .locator(".conversation-row")
    .filter({ hasText: "会话 2" })
    .locator(".conversation")
    .click({ modifiers: ["Shift"] });
  assert.equal(
    await page
      .locator(".conversation-row.selected .conversation")
      .evaluateAll(
        (buttons) =>
          new Set(buttons.map((button) => button.dataset.sidebarSession)).size,
      ),
    2,
    "range uses the clicked occurrence in Recent",
  );
  await row("消息操作回归").locator(".conversation").click();
  await row("会话 2")
    .locator(".conversation")
    .click({ modifiers: ["Shift"] });
  await page
    .locator(".conversation-row")
    .filter({ hasText: "会话 3" })
    .locator(".conversation")
    .click({ modifiers: ["Control"] });
  assert.equal(
    await page
      .locator(".conversation-row.selected .conversation")
      .evaluateAll(
        (buttons) =>
          new Set(buttons.map((button) => button.dataset.sidebarSession)).size,
      ),
    4,
  );
  await openMenu(row("会话 2"));
  await page.getByRole("menuitem", { name: "归档", exact: true }).click();
  await expect
    .poll(async () =>
      page.evaluate(async () => {
        const results = await Promise.all(
          ["default", "independent"].map((project) =>
            window.yomni.conversations.list(project),
          ),
        );
        return results
          .flatMap((result) => result.value ?? [])
          .filter((item) => item.archived).length;
      }),
    )
    .toBe(4);
  await expect(page.locator(".activity-unread-dot")).toHaveCount(0);
  const header = page.locator(".yomni-animated-sidebar-header");
  const bell = await header.locator(".notification-entry").boundingBox();
  const search = await header
    .locator(".app-sidebar-header-action")
    .boundingBox();
  assert(bell.x < search.x);
  assert.equal(
    await header.locator(".notification-entry svg").getAttribute("width"),
    "15",
  );
  assert.equal(
    await header
      .locator(".app-sidebar-header-action svg")
      .getAttribute("width"),
    "15",
  );
  const sidebar = page.locator(".shell > .yomni-chat-app-sidebar");
  const handle = page.locator(".sidebar-resize-handle");
  const box = await handle.boundingBox();
  const sb = await sidebar.boundingBox();
  assert(
    Math.abs(box.x - (sb.x + sb.width)) < 8,
    "resize handle must sit on sidebar edge",
  );
  await page.mouse.move(box.x + 3, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(box.x + 83, box.y + 100, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(async () => (await sidebar.boundingBox()).width)
    .toBeGreaterThan(300);
  const wide = await handle.boundingBox();
  await page.mouse.move(wide.x + 3, wide.y + 100);
  await page.mouse.down();
  await page.mouse.move(wide.x - 280, wide.y + 100, { steps: 10 });
  await page.mouse.up();
  await expect(page.locator(".shell")).toHaveClass(/sidebar-collapsed/);
  await page.evaluate(() =>
    window.dispatchEvent(new Event("yomni.toggle-sidebar")),
  );
  await expect(sidebar).toBeVisible();
  await expect
    .poll(async () => (await sidebar.boundingBox()).width)
    .toBeGreaterThanOrEqual(220);
  const longTitle =
    "调整主题与未读提示样式，同时验证状态图标下方的长标题渐隐与右侧对齐";
  await page.evaluate(
    async ({ id, title }) => {
      await window.yomni.conversations.update(id, { title, archived: false });
    },
    { id, title: longTitle },
  );
  await page.reload();
  const longRow = page
    .locator(".conversation-row")
    .filter({ hasText: longTitle })
    .first();
  await expect(longRow).toBeVisible();
  await openMenu(longRow);
  await page.getByRole("menuitem", { name: "标记为未读", exact: true }).click();
  await page.mouse.move(900, 200);
  await expect(longRow.locator(".sidebar-row-status")).toBeVisible();
  await page.screenshot({ path: join(artifacts, "long-title-status.png") });
  await longRow.hover();
  await expect(longRow.locator(".conversation-pin")).toHaveCSS("opacity", "1");
  await page.screenshot({ path: join(artifacts, "long-title-actions.png") });
  assert.deepEqual(errors, []);
  console.log(
    "PASS: unread menus/persistence/background completion/ancestor indicators, hover masking, Shift cross-list batch selection/archive, resize/collapse and header icon order.",
  );
} catch (error) {
  await page?.screenshot({ path: join(artifacts, "failure.png") });
  throw error;
} finally {
  await app?.close();
  console.log("Sidebar interaction evidence:", artifacts);
}
