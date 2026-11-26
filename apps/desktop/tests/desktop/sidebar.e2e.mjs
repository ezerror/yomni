import { _electron as electron, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "yomni-sidebar-"));
const artifacts = resolve("artifacts/desktop", `sidebar-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
await mkdir(join(data, "plugins"));
const projects = [
  ["default", "Default"],
  ["files", "用来测试的文件夹"],
  ["yomni", "yomni"],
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
const personal = conversation(
  "independent",
  "分析并改进 Agent 左侧界面的导航结构、交互细节和长标题展示方式",
  { pinned: true },
);
const pinned = conversation("files", "文件工具能力确认", { pinned: true });
const running = conversation("files", "创建猫咪头像");
const organizing = conversation("yomni", "整理图片素材");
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
  await page.waitForFunction(() => Boolean(window.yomni));
  await page.evaluate(async () => {
    localStorage.setItem("yomni.theme", JSON.stringify({ mode: "dark" }));
    localStorage.setItem("yomni.locale", "zh-CN");
    await window.yomni.models.saveProfile({
      name: "Sidebar fixture",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:1/v1",
      defaultModel: "fixture",
      models: ["fixture"],
    });
  });
  await page.reload();
  const sidebar = page.locator(".app-sidebar");
  const newChat = sidebar.getByRole("button", { name: "新对话", exact: true });
  const tree = sidebar.locator('.project-tree[data-project-id="files"]');
  const projectButton = tree.getByRole("button", {
    name: "用来测试的文件夹",
    exact: true,
  });
  await sidebar
    .locator(".conversation")
    .filter({ hasText: pinned.title })
    .click();
  await expect(page.locator(".topbar")).toContainText(pinned.title);
  await newChat.hover();
  await expect(page.getByRole("tooltip")).toContainText(
    "新对话归属：用来测试的文件夹",
  );
  await newChat.click();
  await expect(page.locator(".composer-project-trigger")).toContainText(
    "用来测试的文件夹",
  );
  assert.equal(
    (await page.evaluate(() => window.yomni.projects.list())).activeId,
    "files",
  );
  await newChat.click();
  await expect(page.locator(".composer-project-trigger")).toContainText(
    "用来测试的文件夹",
  );
  await sidebar
    .locator(".conversation")
    .filter({ hasText: personal.title })
    .click();
  await expect(page.locator(".topbar")).toContainText(personal.title);
  await page.locator(".topbar").hover();
  await newChat.hover();
  await expect(page.getByRole("tooltip")).toHaveText("新对话");
  await newChat.click();
  assert.equal(
    (await page.evaluate(() => window.yomni.projects.list())).activeId,
    "independent",
  );
  await projectButton.click();
  await expect(projectButton).toHaveAttribute("aria-expanded", "false");
  await expect(
    sidebar.locator(".conversation-list-heading h2").first(),
  ).toHaveText("置顶");
  await expect(sidebar.locator(".conversation-row")).toHaveCount(22);
  await expect(sidebar.locator(".conversation-row").first()).toContainText(
    personal.title,
  );
  await expect(sidebar.locator(".conversation-group h3")).toHaveCount(0);
  await expect(sidebar.locator(".app-sidebar-search")).toHaveCount(0);

  const longRow = sidebar.locator(".conversation-row").first();
  const longTitle = longRow.locator(".conversation-row-title");
  const longText = longRow.locator(".yomni-sidebar-overflow-text");
  const longClip = longRow.locator(".yomni-sidebar-overflow-clip");
  await page.locator(".topbar").hover();
  await expect(longTitle).toHaveAttribute("data-overflow", "");
  assert.notEqual(
    await longClip.evaluate((node) => getComputedStyle(node).maskImage),
    "none",
  );
  await expect(longRow.locator(".conversation")).toHaveCSS(
    "padding-right",
    "8px",
  );
  const fullWidth = await longTitle.boundingBox();
  await longRow.hover();
  assert.ok(
    (await longTitle.boundingBox()).width < fullWidth.width,
    "the title reserves room for the visible hover tools",
  );
  await expect(longText).toHaveCSS(
    "animation-name",
    "yomni-sidebar-title-scroll",
  );

  const endTranslation = await longText.evaluate(async (node) => {
    const animation = node.getAnimations()[0];
    if (!animation) throw new Error("missing title animation");
    animation.pause();
    animation.currentTime = animation.effect.getComputedTiming().endTime;
    await new Promise(requestAnimationFrame);
    return new DOMMatrixReadOnly(getComputedStyle(node).transform).m41;
  });
  assert.ok(
    endTranslation < -20,
    "hover animation reveals the trailing title text",
  );
  await page.locator(".topbar").hover();
  await expect(longText).toHaveCSS("animation-name", "none");
  await expect(longText).toHaveCSS("transform", "none");

  await expect(
    sidebar.locator(".app-sidebar-collapse, .yomni-animated-sidebar-footer"),
  ).toHaveCount(0);
  await expect(sidebar.locator(".notification-entry")).toHaveCount(1);
  await expect(page.locator(".activity-bar .notification-entry")).toHaveCount(
    0,
  );
  const pinHeading = sidebar.locator(".conversation-list-heading").first();
  await pinHeading.click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "手动排序", exact: true }),
  ).toBeVisible();
  await page.getByRole("menuitem", { name: "手动排序", exact: true }).click();
  await expect(
    sidebar.locator(".conversation-sort-item").first(),
  ).toHaveAttribute("draggable", "true");
  const pinSortItems = pinHeading
    .locator("..")
    .locator("..")
    .locator(".conversation-sort-item");
  const beforeOrder = await pinSortItems
    .locator(".conversation-row-title")
    .allTextContents();
  await pinSortItems.first().dragTo(pinSortItems.last());
  await expect(pinSortItems.first()).toContainText(beforeOrder[1]);
  assert.ok(
    JSON.parse(
      await page.evaluate(
        () => localStorage.getItem("yomni.sidebar.order.personal") ?? "[]",
      ),
    ).length === 2,
  );

  await pinHeading.click({ button: "right" });
  await page.getByRole("menuitem", { name: "最近更新", exact: true }).click();
  await expect(
    sidebar.locator(".conversation-sort-item").first(),
  ).toHaveAttribute("draggable", "false");
  await pinHeading.click({ button: "right" });
  await page.getByRole("menuitem", { name: "手动排序", exact: true }).click();
  await expect(pinSortItems.first()).toContainText(beforeOrder[1]);
  await pinHeading.click({ button: "right" });
  await page.getByRole("menuitem", { name: "最近更新", exact: true }).click();

  const recentHeading = sidebar.locator(
    ".conversation-list-heading.has-new-conversation",
  );
  const recentSection = recentHeading.locator("..").locator("..");
  await recentHeading.click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "显示项目对话", exact: true })
    .click();
  await expect(recentSection.locator(".conversation-row")).toHaveCount(1);
  assert.equal(
    await page.evaluate(() =>
      localStorage.getItem("yomni.sidebar.recent-projects"),
    ),
    "false",
  );
  await recentHeading.click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "显示项目对话", exact: true })
    .click();
  await expect(recentSection.locator(".conversation-row")).toHaveCount(20);

  await page.locator(".composer-project-trigger").click();
  await expect(
    page.locator(".composer-project-options.yomni-menu-surface"),
  ).toBeVisible();
  await page
    .getByRole("textbox", { name: "搜索项目", exact: true })
    .fill("默认");
  await expect(page.locator(".composer-project-options")).toContainText(
    "默认项目",
  );
  await expect(page.locator(".composer-project-options")).not.toContainText(
    "用来测试的文件夹",
  );
  await page.screenshot({ path: join(artifacts, "composer-project-menu.png") });
  await page.keyboard.press("Escape");
  for (const name of ["置顶", "最近", "项目"]) {
    const toggle = sidebar
      .locator(".sidebar-group-toggle, .yomni-animated-sidebar-group-label")
      .filter({ hasText: new RegExp("^" + name) });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
  }
  await expect(projectButton).toHaveCSS("font-size", "14px");

  const headingInsets = await sidebar.evaluate((element) => [
    element
      .querySelector(".project-picker .yomni-animated-sidebar-group-label")
      .getBoundingClientRect().left + 8,
    [...element.querySelectorAll(".conversation-list-heading h2")]
      .at(-1)
      .getBoundingClientRect().left,
  ]);
  assert.ok(
    Math.abs(headingInsets[0] - headingInsets[1]) <= 1,
    "section heading alignment",
  );

  await page.locator(".topbar").hover();
  await projectButton.hover();
  await expect(page.locator(".project-preview")).toBeVisible();
  await expect(page.locator(".project-preview-count")).toContainText(
    "25 个对话",
  );
  await expect(page.locator(".project-preview-path")).toContainText(
    join(data, "files"),
  );
  const previewPath = page.locator(".project-preview-path");
  const previewArrow = previewPath.locator("[data-icon='arrow-up-right']");
  await expect(previewPath).toHaveCSS("border-radius", "7px");
  await expect(previewArrow).toHaveCSS("opacity", "0");
  await previewPath.hover();
  await expect(previewArrow).toHaveCSS("opacity", "1");
  await page.locator(".project-preview-title").hover();
  await expect(previewArrow).toHaveCSS("opacity", "0");
  await page.screenshot({ path: join(artifacts, "project-preview.png") });
  await page.locator(".topbar").hover();
  await expect(page.locator(".project-preview")).toHaveCount(0);
  const projectGroupMore = sidebar.locator(
    ".project-group-menu > .yomni-menu-trigger",
  );

  await recentHeading.click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "显示项目对话", exact: true })
    .click();
  await expect(recentSection.locator(".conversation-row")).toHaveCount(1);
  await projectGroupMore.click();
  await page.getByRole("menuitem", { name: "整理侧边栏", exact: true }).hover();
  await page.getByRole("menuitem", { name: "合并显示", exact: true }).click();
  await expect(sidebar.locator(".project-tree")).toHaveCount(0);
  await expect(recentSection.locator(".conversation-row")).toHaveCount(20);
  await recentHeading.click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "显示项目对话", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("menuitem", { name: "整理侧边栏", exact: true }).hover();
  await page.getByRole("menuitem", { name: "按项目显示", exact: true }).click();
  await expect(projectButton).toBeVisible();
  await expect(recentSection.locator(".conversation-row")).toHaveCount(1);
  await recentHeading.click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "显示项目对话", exact: true })
    .click();
  await expect(recentSection.locator(".conversation-row")).toHaveCount(20);
  const projectHeading = sidebar.locator(
    ".project-picker .yomni-animated-sidebar-group-heading",
  );
  const headingCenters = await projectHeading.evaluate((element) =>
    [
      ".yomni-animated-sidebar-group-label",
      ".project-group-menu > .yomni-menu-trigger",
      ".yomni-animated-sidebar-group-actions > button",
    ].map((selector) => {
      const bounds = element.querySelector(selector).getBoundingClientRect();
      return bounds.top + bounds.height / 2;
    }),
  );
  assert.ok(
    Math.max(...headingCenters) - Math.min(...headingCenters) <= 1,
    "project title and both actions are vertically centered",
  );

  const groupActionBounds = await sidebar.evaluate((element) =>
    [
      element.querySelector(
        ".project-picker .yomni-animated-sidebar-group-actions > button",
      ),
      ...element.querySelectorAll(
        ".conversation-list-heading:not(.has-new-conversation) > .yomni-menu-trigger, .recent-new-conversation",
      ),
    ].map((button) => {
      const box = button.getBoundingClientRect();
      const icon = button.querySelector("svg").getBoundingClientRect();
      return {
        x: box.left + box.width / 2,
        width: box.width,
        height: box.height,
        iconX: icon.left + icon.width / 2,
      };
    }),
  );
  assert.ok(
    Math.max(...groupActionBounds.map((box) => box.x)) -
      Math.min(...groupActionBounds.map((box) => box.x)) <=
      1,
    "all group rightmost buttons share a column",
  );
  assert.ok(
    groupActionBounds.every(
      (box) =>
        box.width === 24 &&
        box.height === 24 &&
        Math.abs(box.iconX - box.x) <= 1,
    ),
    "group control and icon sizes are consistent",
  );

  await page.locator(".topbar").hover();

  for (const heading of await sidebar
    .locator(
      ".conversation-list-heading, .project-picker .yomni-animated-sidebar-group-heading",
    )
    .all()) {
    const arrow = heading.locator(
      ".sidebar-group-toggle > svg, .yomni-animated-sidebar-group-label > span",
    );
    await page.locator(".topbar").hover();
    await expect(arrow).toHaveCSS("opacity", "0");
    const before = await heading.boundingBox();
    await heading.hover();
    await expect(arrow).toHaveCSS("opacity", "1");
    assert.deepEqual(
      await heading.boundingBox(),
      before,
      "hover arrow does not move heading",
    );
    await page.locator(".topbar").hover();
    await expect(arrow).toHaveCSS("opacity", "0");
  }
  const groupActions = sidebar.locator(
    ".project-picker .yomni-animated-sidebar-group-actions",
  );
  await expect(groupActions).toHaveCSS("opacity", "0");
  for (const heading of await sidebar
    .locator(".conversation-list-heading")
    .all()) {
    await expect(heading.locator(":scope > .yomni-menu-trigger")).toHaveCSS(
      "opacity",
      "0",
    );
    await heading.hover();
    await expect(heading.locator(":scope > .yomni-menu-trigger")).toHaveCSS(
      "opacity",
      "1",
    );
    await heading.locator(".sidebar-group-toggle").click();
    await page.locator(".topbar").hover();
    await expect(heading.locator(":scope > .yomni-menu-trigger")).toHaveCSS(
      "opacity",
      "0",
    );
    await heading.locator(".sidebar-group-toggle").click();
  }
  await projectHeading.hover();
  await expect(groupActions).toHaveCSS("opacity", "1");
  await projectHeading.locator(".yomni-animated-sidebar-group-label").click();
  await page.locator(".topbar").hover();
  await expect(groupActions).toHaveCSS("opacity", "0");
  await projectHeading.locator(".yomni-animated-sidebar-group-label").click();
  await projectHeading.hover();
  await page.screenshot({ path: join(artifacts, "group-alignment.png") });
  await expect(projectButton.locator("[data-icon='folder']")).toHaveCount(1);
  await expect(newChat).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await newChat.hover();
  await expect(page.getByRole("tooltip")).toHaveText("新对话");
  await page.locator(".topbar").hover();
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("展开不丢失草稿");
  await projectButton.click();
  await expect(projectButton).toHaveAttribute("aria-expanded", "true");
  await expect(projectButton.locator("[data-icon='folder-open']")).toHaveCount(
    1,
  );

  for (const row of [
    tree.locator(".project-row"),
    tree.locator(".conversation-row").first(),
  ]) {
    const controls = row.locator(
      ":scope > .yomni-menu-trigger, :scope > .project-new, :scope > .conversation-pin",
    );
    await page.locator(".topbar").hover();
    for (const control of await controls.all())
      await expect(control).toHaveCSS("opacity", "0");
    await row.hover();
    for (const control of await controls.all())
      await expect(control).toHaveCSS("opacity", "1");
    await page.locator(".topbar").hover();
    for (const control of await controls.all())
      await expect(control).toHaveCSS("opacity", "0");
  }

  const rowMetrics = await tree.evaluate((element) => {
    const row = element.querySelector(".conversation");
    const project = element.querySelector(".project-select");
    const list = element.querySelector(".conversation-list");
    return {
      rowHeight: row.getBoundingClientRect().height,
      projectHeight: project.getBoundingClientRect().height,
      rowFont: getComputedStyle(row).fontFamily,
      projectFont: getComputedStyle(project).fontFamily,
      lineHeight: getComputedStyle(row).lineHeight,
      listMargin: getComputedStyle(list).marginTop,
    };
  });
  assert.equal(rowMetrics.rowHeight, 32);
  assert.equal(rowMetrics.projectHeight, 32);
  assert.equal(rowMetrics.rowFont, rowMetrics.projectFont);
  assert.equal(rowMetrics.lineHeight, "20px");
  assert.equal(rowMetrics.listMargin, "0px");

  const childRow = tree.locator(".conversation-row").first();
  await childRow.hover();
  const childBounds = await tree.evaluate((element) => {
    const project = element
      .querySelector(".project-row")
      .getBoundingClientRect();
    const row = element
      .querySelector(".conversation-row")
      .getBoundingClientRect();
    const text = element
      .querySelector(".conversation-row-title")
      .getBoundingClientRect();
    return {
      projectLeft: project.left,
      projectWidth: project.width,
      left: row.left,
      width: row.width,
      textInset: text.left - row.left,
    };
  });
  assert.ok(
    Math.abs(childBounds.left - childBounds.projectLeft) <= 1 &&
      Math.abs(childBounds.width - childBounds.projectWidth) <= 1,
    "nested hover row spans the complete project row",
  );
  assert.equal(childBounds.textInset, 32, "only child text is indented");
  await expect(childRow.locator(":scope > .yomni-menu-trigger")).toHaveCSS(
    "background-color",
    "rgba(0, 0, 0, 0)",
  );
  await expect(tree.locator(".project-row > .yomni-menu-trigger")).toHaveCSS(
    "background-color",
    "rgba(0, 0, 0, 0)",
  );
  await expect(
    tree.locator(".yomni-animated-sidebar-group-label > span"),
  ).toHaveCount(0);
  await expect(
    sidebar.locator(".project-picker .yomni-animated-sidebar-group-label > span"),
  ).toHaveCSS("opacity", "1");
  await expect(childRow).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const rowActionBounds = await sidebar.evaluate((element) =>
    [...element.querySelectorAll(".project-row, .conversation-row")]
      .map((row) => {
        const menu = row.querySelector(":scope > .yomni-menu-trigger");
        const shortcut = row.querySelector(
          ":scope > .project-new, :scope > .conversation-pin",
        );
        if (!menu || !shortcut) return null;
        const host = row.getBoundingClientRect();
        const boxes = [menu, shortcut].map((button) => {
          const box = button.getBoundingClientRect();
          return {
            width: box.width,
            height: box.height,
            y: box.top + box.height / 2,
            inset: host.right - (box.left + box.width / 2),
          };
        });
        return { boxes, centerY: host.top + host.height / 2 };
      })
      .filter(Boolean),
  );
  assert.ok(
    rowActionBounds.every(
      ({ boxes, centerY }) =>
        boxes.every(
          (box) =>
            box.width === 24 &&
            box.height === 24 &&
            Math.abs(box.y - centerY) <= 1,
        ) &&
        Math.abs(boxes[0].inset - 45) <= 1 &&
        Math.abs(boxes[1].inset - 17) <= 1,
    ),
    "project and conversation rows share centered action columns",
  );
  await expect(tree.locator(".conversation-row")).toHaveCount(5);
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toHaveText("展开不丢失草稿");
  assert.equal(
    (await page.evaluate(() => window.yomni.projects.list())).activeId,
    "independent",
  );
  await tree.getByRole("button", { name: "展开显示", exact: true }).click();
  await expect(tree.locator(".conversation-row")).toHaveCount(25);
  await tree.locator(".conversation").filter({ hasText: pinned.title }).click();
  await expect(page.locator(".topbar")).toContainText(pinned.title);
  await expect(projectButton).toHaveAttribute("aria-expanded", "true");
  await projectButton.click();
  await expect(tree.locator(".conversation-row")).toHaveCount(0);
  await expect(page.locator(".topbar")).toContainText(pinned.title);
  await projectButton.click();
  const more = tree.locator(".project-row > .yomni-menu-trigger");

  await more.click();
  await expect(
    page.getByRole("menuitem", { name: "查看归档会话", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("menuitem", { name: "查看隐藏会话", exact: true }),
  ).toHaveCount(0);
  await expect(page.locator(".yomni-menu-dropdown").last()).toHaveCSS(
    "backdrop-filter",
    "blur(18px) saturate(1.15)",
  );
  await expect(page.locator(".yomni-menu-dropdown").last()).toHaveCSS(
    "clip-path",
    "none",
  );
  await page.screenshot({ path: join(artifacts, "project-dropdown.png") });
  await page.keyboard.press("Escape");
  await tree.locator(".project-select").click({ button: "right" });
  await expect(page.locator(".yomni-menu-context")).toBeVisible();
  await expect(page.locator(".yomni-menu-context").last()).toHaveCSS(
    "clip-path",
    "none",
  );
  await page.screenshot({ path: join(artifacts, "project-context.png") });
  await page.keyboard.press("Escape");
  await expect(tree.locator(".conversation-row")).toHaveCount(5);
  await expect(tree).not.toContainText("已完成的文件整理");
  await expect(tree).not.toContainText("隐藏的工具诊断");
  const runId = randomUUID();
  await app.evaluate(
    ({ BrowserWindow }, event) =>
      BrowserWindow.getAllWindows()[0].webContents.send("runs:event", event),
    {
      type: "run.started",
      sessionId: running.id,
      runId,
      eventSequence: 1,
    },
  );
  await expect(tree.locator(".conversation-activity.running")).toHaveCount(1);
  await expect(sidebar.locator(".sidebar-work-section")).toHaveCount(0);
  await app.evaluate(
    ({ BrowserWindow }, event) =>
      BrowserWindow.getAllWindows()[0].webContents.send("runs:event", event),
    {
      type: "run.input.wait",
      waiting: true,
      toolCallId: "question-1",
      sessionId: running.id,
      runId,
      eventSequence: 2,
    },
  );
  await expect(tree.locator(".conversation-activity.waiting")).toHaveAttribute(
    "aria-label",
    "需要你回答",
  );
  await newChat.click();
  await tree
    .locator(".conversation")
    .filter({ hasText: running.title })
    .click();
  await expect(page.locator(".topbar")).toContainText(running.title);
  await app.evaluate(
    ({ ipcMain }, pending) => {
      globalThis.__sidebarApprovals = [pending];
      ipcMain.removeHandler("approvals:list");
      ipcMain.handle("approvals:list", () => globalThis.__sidebarApprovals);
    },
    {
      id: "approval-1",
      sessionId: pinned.id,
      runId: randomUUID(),
      title: "部署确认",
      call: { id: "call-1", name: "fixture.deploy", input: {} },
    },
  );
  await expect(tree.locator(".conversation-activity.approval")).toHaveAttribute(
    "aria-label",
    "确认操作",
  );
  await newChat.click();
  await tree.locator(".conversation").filter({ hasText: pinned.title }).click();
  await expect(page.locator(".yomni-agent-tool-approval")).toBeVisible();
  await expect(
    page.locator(".yomni-agent-tool-approval button").first(),
  ).toBeFocused();
  const organizingRun = randomUUID();
  await app.evaluate(
    ({ BrowserWindow }, event) =>
      BrowserWindow.getAllWindows()[0].webContents.send("runs:event", event),
    {
      type: "run.started",
      sessionId: organizing.id,
      runId: organizingRun,
      eventSequence: 1,
    },
  );
  await expect(sidebar.locator(".conversation-activity.running")).toHaveCount(
    1,
  );
  await page.screenshot({ path: join(artifacts, "workflow-dark.png") });
  await app.evaluate(() => {
    globalThis.__sidebarApprovals = [];
  });
  await app.evaluate(
    ({ BrowserWindow }, event) =>
      BrowserWindow.getAllWindows()[0].webContents.send("runs:event", event),
    {
      type: "run.completed",
      sessionId: running.id,
      runId,
      eventSequence: 5,
    },
  );
  await app.evaluate(
    ({ BrowserWindow }, event) =>
      BrowserWindow.getAllWindows()[0].webContents.send("runs:event", event),
    {
      type: "run.completed",
      sessionId: organizing.id,
      runId: organizingRun,
      eventSequence: 2,
    },
  );
  await expect(sidebar.locator(".conversation-activity")).toHaveCount(0);
  await newChat.click();
  await tree.locator(".conversation-row").first().click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "删除", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("menuitem", { name: "隐藏会话", exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await app.evaluate(({ ipcMain }, receipt) => {
    globalThis.__sidebarSubmissions = [];
    ipcMain.removeHandler("runs:start");
    ipcMain.handle("runs:start", (_event, input) => {
      globalThis.__sidebarSubmissions.push(input);
      return { ok: true, value: { runId: receipt } };
    });
  }, randomUUID());
  await sidebar
    .getByRole("button", { name: "新建独立对话", exact: true })
    .click();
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
        (id) => window.yomni.conversations.get(id),
        submitted.sessionId,
      )
    ).value.projectId,
    "independent",
  );
  await tree
    .getByRole("button", { name: "新对话归属：用来测试的文件夹", exact: true })
    .click();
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
        (id) => window.yomni.conversations.get(id),
        submitted.sessionId,
      )
    ).value.projectId,
    "files",
  );
  await sidebar.getByRole("button", { name: "搜索对话", exact: true }).click();
  await page
    .getByRole("combobox", { name: "搜索对话或运行命令…" })
    .fill("文件读取测试 23");
  await page.getByRole("option", { name: /文件读取测试 23/ }).click();
  await expect(tree.locator(".conversation-row.active")).toContainText(
    "文件读取测试 23",
  );
  await expect(tree.locator(".conversation-row.active")).toBeInViewport();
  await page
    .locator(".activity-bar")
    .getByRole("button", { name: "设置", exact: true })
    .click();
  await expect(page.locator(".activity-bar .notification-entry")).toBeVisible();
  await page.getByRole("button", { name: "主题设置", exact: true }).click();
  await page.getByRole("tab", { name: "浅色", exact: true }).click();
  await page.getByRole("button", { name: "返回对话", exact: true }).click();
  await sidebar.locator(".app-sidebar-work-scroll").evaluate((node) => {
    node.scrollTop = 0;
  });

  await page.getByRole("button", { name: "批准模式", exact: true }).click();
  await expect(
    page.locator(".approval-mode-popover.yomni-menu-surface"),
  ).toBeVisible();
  await expect(page.locator(".approval-mode-popover")).toHaveCSS(
    "border-radius",
    "12px",
  );
  await page.screenshot({ path: join(artifacts, "approval-menu-light.png") });
  await page.keyboard.press("Escape");
  await page.locator(".yomni-model-selector-trigger").click();
  await expect(page.locator(".model-popover.yomni-menu-surface")).toBeVisible();
  await page.screenshot({ path: join(artifacts, "model-menu-light.png") });
  await page.keyboard.press("Escape");

  const messageActions = page
    .locator(".message-row.user .message-actions")
    .first();
  await messageActions.locator("..").hover();
  const actionSizes = await messageActions
    .locator("button")
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const box = button.getBoundingClientRect();
        return { width: box.width, height: box.height };
      }),
    );
  assert.ok(
    actionSizes.length === 2 &&
      actionSizes.every((box) => box.width === 24 && box.height === 24),
  );
  await expect(page.locator(".message-actions-more")).toHaveCount(0);
  await page.screenshot({ path: join(artifacts, "message-actions-light.png") });
  await page.screenshot({ path: join(artifacts, "workflow-light.png") });
  await more.click();
  await expect(page.locator(".yomni-menu-dropdown").last()).toHaveCSS(
    "clip-path",
    "none",
  );
  await page.screenshot({
    path: join(artifacts, "project-dropdown-light.png"),
  });
  await page.keyboard.press("Escape");
  await projectButton.click({ button: "right" });
  await expect(page.locator(".yomni-menu-context").last()).toHaveCSS(
    "clip-path",
    "none",
  );
  await page.screenshot({ path: join(artifacts, "project-context-light.png") });
  await page.keyboard.press("Escape");
  await page.locator(".topbar").hover();
  await projectButton.hover();
  await expect(page.locator(".project-preview")).toBeVisible();
  await expect(page.locator(".project-preview-popover")).toHaveCSS(
    "clip-path",
    "none",
  );
  await page.screenshot({ path: join(artifacts, "project-preview-light.png") });
  await page.locator(".topbar").hover();
  await expect(page.locator(".project-preview")).toHaveCount(0);
  await projectGroupMore.click();
  await page.getByRole("menuitem", { name: "整理侧边栏", exact: true }).hover();
  await expect(page.locator(".yomni-menu-dropdown").last()).toHaveCSS(
    "clip-path",
    "none",
  );
  await page.screenshot({
    path: join(artifacts, "project-group-menu-light.png"),
  });
  await page.keyboard.press("Escape");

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
    await expect(sidebar.locator(".notification-entry")).toBeInViewport();
    const bounds = await sidebar.evaluate((node) => {
      const list = node
        .querySelector(".app-sidebar-work-scroll")
        .getBoundingClientRect();
      const footer = node
        .querySelector(".yomni-animated-sidebar-content")
        .getBoundingClientRect();
      return {
        height: list.height,
        bottom: list.bottom,
        footer: footer.bottom,
      };
    });
    assert.ok(
      bounds.height > 200 && bounds.bottom <= bounds.footer,
      JSON.stringify(bounds),
    );
  }
  await page.screenshot({ path: join(artifacts, "workflow-compact.png") });

  for (const title of [personal.title, pinned.title]) {
    const row = sidebar
      .locator(".conversation-row")
      .filter({
        has: page.locator(".conversation-row-title", { hasText: title }),
      })
      .first();
    await row.hover();
    await row.locator(".conversation-pin").click();
    await expect(
      sidebar
        .locator(".conversation-row")
        .filter({
          has: page.locator(".conversation-row-title", { hasText: title }),
        })
        .first()
        .locator(".conversation-pin"),
    ).toHaveAttribute("aria-label", "置顶");
  }
  await expect(
    sidebar.locator(".sidebar-group-toggle").filter({ hasText: /^置顶$/ }),
  ).toHaveCount(0);
  await page.evaluate(() =>
    window.dispatchEvent(new Event("yomni.toggle-sidebar")),
  );
  await expect(sidebar).not.toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("yomni.toggle-sidebar")),
  );
  await expect(sidebar).toBeVisible();

  const yomniTree = sidebar.locator(".project-tree[data-project-id='yomni']");
  await yomniTree.locator(".project-row > .yomni-menu-trigger").click();
  await page
    .getByRole("menuitem", { name: "归档项目对话", exact: true })
    .click();
  await expect(
    sidebar.locator(".conversation-row").filter({ hasText: organizing.title }),
  ).toHaveCount(0);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: sidebar typography/alignment, hover/fade/scroll, notifications by page, project preview, sorting/drag order, merged layout, archive/hidden filtering, menu surfaces, archive operation, drafts, approvals, search, themes and compact layout.",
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
