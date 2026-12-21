import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { localAuthFixture } from "./local-auth-fixture.mjs";
import {
  prepareAccount,
  workbenchPage,
  nativeServiceCall,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const locale = process.env.YOMNI_INBOX_LOCALE;
const responsive = process.env.YOMNI_INBOX_RESPONSIVE === "1";
const sample = locale?.startsWith("zh")
  ? {
      project: "帮助中心",
      longProject: "帮助中心桌面版发布、入门指南与离线安装文档",
      prompts: {
        question: "确认发布说明的交付格式",
        approval: "保存发布说明审阅意见",
        result: "撰写桌面版发布说明",
      },
      firstQuestion: "发布说明用什么格式交付？",
      nextQuestion: "哪些更新需要重点说明？",
      answer: "重点说明离线安装和工作区切换。",
      checked: "已检查草稿，安装步骤还需要补充。",
      finished: "发布说明草稿已准备好，可以开始审阅。",
    }
  : {
      project: "Help center",
      longProject:
        "Help center desktop rollout and offline installation documentation",
      prompts: {
        question: "Confirm the release notes format",
        approval: "Save the release notes review",
        result: "Draft the desktop release notes",
      },
      firstQuestion: "What format should the release notes use?",
      nextQuestion: "Which changes should the release notes highlight?",
      answer: "Highlight offline installation and workspace switching.",
      checked: "The draft needs one more step in the installation guide.",
      finished: "The release notes draft is ready for review.",
    };
// Built-in reads may complete without a prompt. Create a fresh review in
// this isolated workspace for each approval, including the rejection case.
let reviewNumber = 0;
const desktop = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const artifactsRoot = join(desktop, "artifacts/desktop");
await mkdir(artifactsRoot, { recursive: true });
const artifacts = await mkdtemp(join(artifactsRoot, `inbox-${Date.now()}-`));
const profile = join(artifacts, "profile");
const workspace = join(artifacts, "workspace");
await mkdir(workspace, { recursive: true });
await mkdir(profile, { recursive: true });
const auth = await localAuthFixture();
const config = parse(
  await readFile(join(desktop, "config/default.yml"), "utf8"),
);
config.profiles.default.plugins["yomni.user-accounts"].config = auth.config;
config.profiles.default.plugins["yomni.memory"].enabled = false;
await writeFile(join(artifacts, "fixture.yml"), stringify(config));
const plugins = process.env.YOMNI_TEST_SOURCE_PLUGINS
  ? resolve(process.env.YOMNI_TEST_SOURCE_PLUGINS)
  : await prepareBundledPlugins();
const result = {
  artifacts,
  plugins,
  checks: [],
  pageErrors: [],
  requests: [],
  passed: false,
};
const server = createServer(async (request, response) => {
  try {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    if (!raw)
      return response.end(JSON.stringify({ data: [{ id: "inbox-fixture" }] }));
    const input = JSON.parse(raw);
    const user = input.messages?.findLast((item) => item.role === "user");
    const content =
      typeof user?.content === "string"
        ? user.content
        : JSON.stringify(user?.content);
    const kind =
      Object.keys(sample.prompts).find((kind) =>
        content?.includes(sample.prompts[kind]),
      ) ?? "result";
    const answered = input.messages?.some((item) => item.role === "tool");
    const tool = kind === "question" ? "ask_user_question" : "filesystem_create";
    const advertised = input.tools?.map((item) => item.function?.name) ?? [];
    result.requests.push({ kind, answered, tools: advertised });
    const args =
      kind === "question"
        ? {
            questions: [
              {
                id: "format",
                title: sample.firstQuestion,
                options: [
                  { id: "md", title: "Markdown" },
                  { id: "html", title: "HTML" },
                ],
                skippable: false,
              },
              {
                id: "notes",
                title: sample.nextQuestion,
                options: [],
                freeText: true,
                skippable: false,
              },
            ],
          }
        : { path: `review-${++reviewNumber}.md`, content: sample.checked };
    const delta =
      !answered && kind !== "result"
        ? {
            tool_calls: [
              {
                index: 0,
                id: `inbox-${kind}`,
                type: "function",
                function: { name: tool, arguments: JSON.stringify(args) },
              },
            ],
          }
        : { content: kind === "approval" ? sample.checked : sample.finished };
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`,
    );
    response.end(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: delta.tool_calls ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`,
    );
  } catch (error) {
    response.writeHead(500);
    response.end(String(error));
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const env = {
  ...process.env,
  YOMNI_TEST_DATA: profile,
  YOMNI_DATA_DIR: profile,
  YOMNI_DEFAULT_CONFIG: join(artifacts, "fixture.yml"),
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_DEV_BRIDGE_DIR",
  "YOMNI_CONFIG",
  "PAL_CONFIG",
  "PAL_DATA_DIR",
])
  delete env[key];
let app, page;
const logs = [];
const capture = async (name) => {
  await page.waitForTimeout(400);
  // Native capture preserves the complete client area at non-default browser zoom.
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(
      (window) =>
        window.webContents.getURL().startsWith("yomni-application:") &&
        new URL(window.webContents.getURL()).pathname.endsWith("/index.html"),
    );
    return (await window.webContents.capturePage()).toPNG().toString("base64");
  });
  await writeFile(join(artifacts, `${name}.png`), Buffer.from(png, "base64"));
};
const snoozeName = /^(稍后处理|Snooze)$/;
const moreActionsName = /^(更多操作|More actions)$/;
const openConversationName = /^(打开对话|Open conversation)$/;
const searchName = /搜索收件箱|Search inbox/;
const filtersName = /^(筛选|Filters)$/;
const inspectQuestionHeading = async (detail, title) => {
  await expect(
    detail.getByRole("heading", { level: 2, name: title, exact: true }),
  ).toBeVisible();
  await expect(detail.getByText(title, { exact: true })).toHaveCount(1);
};
const inspectQuestionDetail = async (inbox, name) => {
  const detail = inbox.locator(".yomni-inbox-detail");
  await inspectQuestionHeading(detail, sample.firstQuestion);
  const form = detail.locator(
    '.yomni-question-interaction[data-variant="embedded"] .yomni-question-form-embedded',
  );
  await expect(form.getByRole("radio", { name: "Markdown" })).toBeVisible();
  const fitsReadingColumn = await form.evaluate((element) => {
    const form = element.getBoundingClientRect();
    const readingColumn = element
      .closest(".yomni-inbox-detail-content")
      ?.getBoundingClientRect();
    return (
      readingColumn &&
      form.width > 0 &&
      form.width <= 561 &&
      form.left >= readingColumn.left - 1 &&
      form.right <= readingColumn.right + 1
    );
  });
  assert.ok(
    fitsReadingColumn,
    `${name}: question fits within the reading column`,
  );

  const snooze = detail.getByRole("button", { name: snoozeName });
  const more = detail.getByRole("button", { name: moreActionsName });
  await snooze.scrollIntoViewIfNeeded();
  await expect(snooze.locator("svg")).toHaveCount(0);
  await expect(more.locator("svg")).toHaveCount(0);
  const trigger = await snooze.evaluate((button) => {
    const box = button.getBoundingClientRect();
    const label = document
      .createTreeWalker(button, NodeFilter.SHOW_TEXT)
      .nextNode();
    if (!label) return null;
    const range = document.createRange();
    range.selectNodeContents(label);
    const lines = [...range.getClientRects()].filter((line) => line.width > 0);
    return {
      lineCount: lines.length,
      contained: lines.every(
        (line) =>
          line.left >= box.left &&
          line.right <= box.right &&
          line.top >= box.top &&
          line.bottom <= box.bottom,
      ),
      height: box.height,
      center: box.top + box.height / 2,
    };
  });
  assert.equal(trigger?.lineCount, 1, `${name}: Snooze label fits one line`);
  assert.ok(trigger.contained, `${name}: Snooze label fits inside the button`);
  const adjacent = await more.boundingBox();
  assert.ok(adjacent, `${name}: More actions is visible`);
  assert.ok(
    Math.abs(trigger.center - adjacent.y - adjacent.height / 2) <= 1,
    `${name}: reader actions align on one row (${JSON.stringify({ trigger, adjacent })})`,
  );
};
const inspectSnoozeMenu = async (inbox, screenshot) => {
  const snooze = inbox.getByRole("button", { name: snoozeName });
  const menu = page.getByRole("menu", { name: snoozeName });
  await snooze.press("Enter");
  await expect(menu).toBeVisible();
  await expect(
    menu.getByRole("menuitem", { name: /^(30 分钟|30 minutes)$/ }),
  ).toBeFocused();
  await capture(screenshot);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(snooze).toBeFocused();
};
const inspectLayout = async (name, empty) => {
  await page.waitForTimeout(450);
  const metrics = await page.locator(".inbox-workbench").evaluate((root) => {
    const rect = (selector) => {
      const element = root.querySelector(selector);
      if (!element || !element.getClientRects().length) return null;
      const box = element.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    };
    const box = root.getBoundingClientRect();
    return {
      viewport: [innerWidth, innerHeight],
      workbench: { x: box.x, y: box.y, width: box.width, height: box.height },
      overflow: root.scrollWidth - root.clientWidth,
      title: rect(".yomni-management-header h1"),
      header: rect(".yomni-management-header-content"),
      tabIndicator: rect("[data-tabs-indicator]"),
      toolbar: rect(".inbox-queue-toolbar"),
      search: rect(".inbox-queue-toolbar .yomni-input-shell"),
      body: rect(".inbox-body"),
      queueContent: rect(".yomni-inbox-queue"),
      emptyIcon: rect(".yomni-collection-state-icon"),
      emptyTitle: rect(".yomni-collection-state strong"),
      list: rect(".yomni-collection-detail-list"),
      detail: rect(".yomni-collection-detail-pane"),
      back: rect(".yomni-collection-detail-back"),
      firstItem: rect(".yomni-inbox-item"),
      listRows: [...root.querySelectorAll(".yomni-inbox-item")]
        .filter((row) => row.getClientRects().length)
        .map((row) => ({
          title: row
            .querySelector(".yomni-inbox-item-title")
            .getBoundingClientRect().y,
          time: row
            .querySelector(".yomni-inbox-item-time")
            .getBoundingClientRect().y,
          timeRight: row
            .querySelector(".yomni-inbox-item-time")
            .getBoundingClientRect().right,
          meta: row
            .querySelector(".yomni-inbox-item-meta")
            .getBoundingClientRect().y,
        })),
    };
  });
  result.layouts ??= [];
  result.layouts.push({ name, ...metrics });
  assert.ok(metrics.overflow <= 1, `${name}: no horizontal page overflow`);
  assert.ok(
    metrics.tabIndicator &&
      Math.abs(
        metrics.tabIndicator.y +
          metrics.tabIndicator.height -
          (metrics.header.y + metrics.header.height),
      ) <= 1,
    `${name}: active tab underline sits on the header border`,
  );
  if (metrics.list) {
    assert.ok(
      metrics.toolbar && metrics.search,
      `${name}: search is visible in the queue`,
    );
    assert.ok(
      Math.abs(metrics.title.x - metrics.search.x) <= 1,
      `${name}: heading and queue search share a leading edge`,
    );
    if (!empty)
      assert.ok(
        metrics.firstItem &&
          metrics.toolbar.y + metrics.toolbar.height <= metrics.firstItem.y + 1,
        `${name}: queue controls sit above notifications`,
      );
  }
  assert.ok(metrics.body.height > 150, `${name}: body uses remaining height`);
  if (empty) {
    const { queueContent, emptyIcon, emptyTitle } = metrics;
    assert.ok(
      queueContent && emptyIcon && emptyTitle,
      `${name}: empty state is visible`,
    );
    const contentCenterX = queueContent.x + queueContent.width / 2;
    const contentCenterY = queueContent.y + queueContent.height / 2;
    const emptyCenterY = (emptyIcon.y + emptyTitle.y + emptyTitle.height) / 2;
    assert.ok(
      Math.abs(emptyCenterY - contentCenterY) <= 4,
      `${name}: empty state is vertically centered below the queue toolbar`,
    );
    for (const element of [emptyIcon, emptyTitle])
      assert.ok(
        Math.abs(element.x + element.width / 2 - contentCenterX) <= 4,
        `${name}: empty state is horizontally centered in the queue`,
      );
  } else if (metrics.body.width > 760) {
    assert.ok(
      metrics.list && metrics.detail,
      `${name}: list and detail visible together`,
    );
    assert.ok(
      metrics.list.width >= 260 && metrics.list.width <= 400,
      `${name}: bounded list width`,
    );
    const paneGap = metrics.detail.x - (metrics.list.x + metrics.list.width);
    assert.ok(
      Math.abs(paneGap) <= 1,
      `${name}: list and detail meet at the divider`,
    );
    assert.equal(metrics.listRows.length, 3, `${name}: all rows have dates`);
    const dates = metrics.listRows.map(({ timeRight }) => timeRight);
    assert.ok(
      Math.max(...dates) - Math.min(...dates) <= 1,
      `${name}: dates align across groups`,
    );
    assert.ok(
      metrics.listRows.every(
        ({ title, time, meta }) =>
          Math.abs(title - time) <= 5 && meta > title + 8,
      ),
      `${name}: title and time sit above metadata`,
    );
  } else {
    assert.ok(
      !metrics.list && metrics.detail,
      `${name}: narrow detail replaces the list`,
    );
    assert.ok(
      !metrics.toolbar && !metrics.search,
      `${name}: queue controls are hidden in narrow detail`,
    );
    assert.ok(metrics.back, `${name}: narrow detail has a visible back button`);
  }
  await capture(name);
};
const layoutMatrix = async (phase) => {
  for (const [width, height] of [
    [2560, 1440],
    [1920, 1080],
    [1600, 900],
    [1366, 768],
    [1280, 720],
    [1024, 768],
    [800, 640],
  ]) {
    await resizeNativeWorkbench(app, page, width, height);
    await inspectLayout(`${phase}-${width}x${height}`, phase === "empty");
  }
  await resizeNativeWorkbench(app, page, 1280, 900);
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  for (const [width, height] of [
    [1920, 1080],
    [800, 640],
  ]) {
    await resizeNativeWorkbench(app, page, width, height);
    await inspectLayout(`${phase}-dark-${width}x${height}`, phase === "empty");
  }
  await nativeServiceCall(page, "appearance", "setMode", { mode: "light" });
  const setZoom = (zoom) =>
    app.evaluate(({ BrowserWindow }, zoom) => {
      const window = BrowserWindow.getAllWindows().find(
        (window) =>
          window.webContents.getURL().startsWith("yomni-application:") &&
          new URL(window.webContents.getURL()).pathname.endsWith("/index.html"),
      );
      window.webContents.setZoomFactor(zoom);
    }, zoom);
  for (const [width, height, zoom] of [
    [1280, 900, 1.25],
    [1280, 900, 0.8],
    [800, 640, 1.25],
  ]) {
    await resizeNativeWorkbench(app, page, width, height);
    await setZoom(zoom);
    await expect
      .poll(() => page.evaluate(() => innerWidth))
      .toBe(Math.round(width / zoom));
    await inspectLayout(
      `${phase}-${width}x${height}-zoom-${Math.round(zoom * 100)}`,
      phase === "empty",
    );
    await setZoom(1);
  }
  await resizeNativeWorkbench(app, page, 1280, 900);
};
try {
  app = await electron.launch({
    args: [join(desktop, "tests/desktop/bootstrap.mjs")],
    cwd: desktop,
    env,
    timeout: 60000,
  });
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on("data", (chunk) => logs.push(String(chunk)));
  page = await workbenchPage(app);
  page.on("pageerror", (error) => result.pageErrors.push(error.message));
  page.setDefaultTimeout(20000);
  await prepareAccount(page, auth.credentials);
  if (locale) {
    await page.evaluate(
      (locale) => localStorage.setItem("yomni.locale", locale),
      locale,
    );
    await page.reload();
  }
  await page.locator(".composer textarea").waitFor({ state: "visible" });
  await resizeNativeWorkbench(app, page, 1280, 900);
  await page.evaluate(async () => {
    const slot = "yomni.app-shell.workspace";
    const root = (request) =>
      globalThis.yomniPlatform.ui.slotCall({ slot, locale: "en", request });
    const mounted = await root({ operation: "mount", slot, context: {} });
    const contribution = mounted.snapshot.contributions.find(
      (item) => item.owner === "yomni.app-conversations",
    );
    if (!contribution) throw new Error("Conversation workspace unavailable");
    globalThis.__inboxAcceptance = {
      root,
      mount: mounted.id,
      call: (alias, method, input = {}, scope = {}) =>
        root({
          operation: "service",
          mount: mounted.id,
          handle: contribution.handle,
          request: { operation: "call", alias, method, input, scope },
        }),
    };
  });
  const call = (alias, method, input = {}, scope = {}) =>
    page.evaluate(
      ({ alias, method, input, scope }) =>
        globalThis.__inboxAcceptance.call(alias, method, input, scope),
      { alias, method, input, scope },
    );
  await call("projectOperations", "importDirectory", {
    path: workspace,
    displayName: responsive ? sample.longProject : sample.project,
  });
  const projects = (await call("projects", "snapshot")).snapshot;
  const project = projects.items.find((item) => item.id === projects.activeId);
  const model = await call("modelOperations", "save", {
    name: "Inbox local fixture",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: "local-fixture-only",
    defaultModel: "inbox-fixture",
    models: ["inbox-fixture"],
    enabled: true,
  });
  const selection = {
    profileId: model.id,
    model: "inbox-fixture",
    reasoningEffort: "none",
  };
  await call("modelOperations", "setDefault", { selection });
  await call("toolsManagement", "setLoadingMode", {
    tools: ["ask_user_question", "filesystem_create"],
    mode: "resident",
  });
  await call("toolsManagement", "setApprovalMode", { mode: "ask" });
  await page
    .locator('[data-workbench-id="yomni.notifications.inbox"]')
    .first()
    .click();
  await expect(page.locator(".inbox-workbench")).toBeVisible();
  if (locale) {
    await expect(
      page.locator(".inbox-workbench").getByRole("heading", { level: 1 }),
    ).toHaveText(locale.startsWith("zh") ? "收件箱" : "Inbox");
  }
  await capture("empty-light");
  if (responsive) await layoutMatrix("empty");
  result.checks.push("Inbox opens through its declared workbench contribution");
  const runs = [];
  for (const kind of ["question", "approval", "result"]) {
    const conversation = await call(
      "workflowWrite",
      "create",
      { args: [project.id] },
      { projectId: project.id },
    );
    const run = await call(
      "runsCommands",
      "start",
      {
        args: [
          {
            projectId: project.id,
            sessionId: conversation.id,
            content: sample.prompts[kind],
            selection,
          },
        ],
      },
      { projectId: project.id, sessionId: conversation.id },
    );
    runs.push({ kind, sessionId: conversation.id, ...run });
  }
  result.runs = runs;
  await expect(page.locator(".yomni-inbox-item")).toHaveCount(3);
  const inbox = page.locator(".inbox-workbench");
  const detail = inbox.locator(".yomni-inbox-detail");
  const queue = inbox.locator(".yomni-collection-detail-list");
  const question = queue
    .locator(".yomni-inbox-item")
    .filter({ hasText: sample.firstQuestion });
  const approval = queue
    .locator(".yomni-inbox-item")
    .filter({ hasText: /创建文件|Create file/ });
  const update = queue
    .locator(".yomni-inbox-item")
    .filter({ hasText: sample.finished });
  const search = inbox.getByRole("textbox", { name: searchName });
  const filters = inbox.getByRole("button", { name: filtersName });
  await expect(
    queue.getByRole("heading", { name: /^(待处理请求|Requests)\s*2$/ }),
  ).toBeVisible();
  await expect(
    queue.getByRole("heading", { name: /^(通知动态|Updates)\s*1$/ }),
  ).toBeVisible();
  if (responsive) await layoutMatrix("populated");
  await question.click();
  await capture("inbox-light");
  if (process.env.YOMNI_INBOX_INTERACTIVE !== "1") {
    await question.focus();
    await page.keyboard.press("End");
    await expect(update).toHaveAttribute("aria-current", "true");
    await approval.click();
    await capture("overview-approval-light");
    await update.click();
    await expect(
      detail.getByRole("button", { name: openConversationName }),
    ).toBeVisible();
    await capture("overview-result-light");
    const moreMenu = page.getByRole("menu", { name: moreActionsName });
    await detail.getByRole("button", { name: moreActionsName }).press("Enter");
    await expect(
      moreMenu.getByRole("menuitem", { name: /^(标为已读|Mark read)$/ }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(moreMenu).toBeHidden();
  }
  await writeFile(
    join(artifacts, "ready.json"),
    JSON.stringify({ artifacts, projectId: project.id, runs }, null, 2),
  );
  console.log(`INBOX_READY ${artifacts}`);
  if (process.env.YOMNI_INBOX_INTERACTIVE === "1") {
    for (;;) {
      try {
        await readFile(join(artifacts, "finish.json"));
        break;
      } catch {}
      await new Promise((done) => setTimeout(done, 500));
    }
  } else {
    const snapshot = () => call("notificationsQuery", "snapshot");
    const questionItem = async () =>
      (await snapshot()).items.find((item) => item.kind === "question");
    result.checks.push(
      "Requests and updates share a queue, keyboard selection crosses groups, and unread updates offer Mark read",
    );
    // Reading is independent from answering or approving.
    await inbox.getByRole("button", { name: /全部已读|Mark all read/ }).click();
    await expect(page.locator(".yomni-inbox-item")).toHaveCount(2);
    await expect
      .poll(
        async () =>
          (await snapshot()).items.filter((item) => item.pending).length,
      )
      .toBe(2);
    result.checks.push(
      "Mark all read preserves both live requests and moves only the result to history",
    );
    await inbox.getByRole("tab", { name: /历史|History/ }).click();
    await expect(page.locator(".yomni-inbox-item")).toHaveCount(1);
    await page.locator(".yomni-inbox-item").click();
    await expect(detail).toContainText(sample.finished);
    await capture("result-history-light");
    await inbox.getByRole("tab", { name: /待关注|Needs attention/ }).click();
    await question.click();
    await inspectQuestionDetail(inbox, "wide light");
    await capture("question-light");
    await inspectSnoozeMenu(inbox, "snooze-menu-light");
    const more = detail.getByRole("button", { name: moreActionsName });
    const moreMenu = page.getByRole("menu", { name: moreActionsName });
    await more.press("Enter");
    await expect(
      moreMenu.getByRole("menuitem", { name: openConversationName }),
    ).toBeVisible();
    await expect(
      moreMenu.getByRole("menuitem", { name: /^(取消请求|Cancel request)$/ }),
    ).toBeVisible();
    await expect(
      moreMenu.getByRole("menuitem", { name: /^(标为已读|Mark read)$/ }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(moreMenu).toBeHidden();

    await detail.getByRole("button", { name: snoozeName }).click();
    await page
      .getByRole("menu", { name: snoozeName })
      .getByRole("menuitem", { name: /^(30 分钟|30 minutes)$/ })
      .click();
    await expect(question).toHaveCount(0);
    await expect
      .poll(async () => !!(await questionItem())?.snoozedUntil)
      .toBe(true);
    assert.equal((await questionItem()).pending, true);
    await inbox.getByRole("tab", { name: /^(稍后处理|Snoozed)$/ }).click();
    await question.click();
    await detail
      .getByRole("button", { name: /^(立即恢复|Resume now)$/ })
      .click();
    await expect(question).toHaveCount(0);
    await expect
      .poll(async () => !!(await questionItem())?.snoozedUntil)
      .toBe(false);
    assert.equal((await questionItem()).pending, true);
    await inbox.getByRole("tab", { name: /待关注|Needs attention/ }).click();
    await question.click();
    result.checks.push(
      "Snoozing and resuming preserves the original pending question and moves it between queues",
    );

    await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
    await inspectQuestionDetail(inbox, "wide dark");
    await capture("question-dark");
    await resizeNativeWorkbench(app, page, 800, 760);
    await inspectQuestionDetail(inbox, "narrow dark");
    await capture("question-narrow-dark");
    await inspectSnoozeMenu(inbox, "snooze-menu-narrow-dark");
    result.checks.push(
      "The embedded question fits the reading column, text-only actions align, and the Snooze menu restores focus",
    );
    await expect(queue).toBeHidden();
    await expect(search).toBeHidden();
    await expect(filters).toBeHidden();
    await inbox.getByRole("button", { name: /返回|Back/, exact: true }).click();
    await expect(question).toBeVisible();
    await expect(search).toBeVisible();
    await expect(filters).toBeVisible();
    await capture("list-narrow-dark");
    await question.click();
    await inspectQuestionHeading(detail, sample.firstQuestion);
    await inbox.getByRole("radio", { name: "Markdown", exact: true }).click();
    await inspectQuestionHeading(detail, sample.nextQuestion);
    await expect(
      detail.getByText(sample.firstQuestion, { exact: true }),
    ).toHaveCount(0);
    await page.locator(".inbox-workbench textarea").fill(sample.answer);
    await page.locator(".inbox-workbench textarea").press("Control+Enter");
    await expect(question).toHaveCount(0);
    await expect
      .poll(
        async () =>
          (await snapshot()).items.find((item) => item.kind === "question")
            ?.pending,
      )
      .toBe(false);
    result.checks.push(
      "Each active question appears once as the reader heading, and answering resumes the real run",
    );
    await resizeNativeWorkbench(app, page, 1280, 900);
    await approval.click();
    const approve = detail.getByRole("button", {
      name: /允许一次|Approve once/,
    });
    const reject = detail.getByRole("button", { name: /^(拒绝|Reject)$/ });
    const [approveBox, rejectBox] = await Promise.all([
      approve.boundingBox(),
      reject.boundingBox(),
    ]);
    assert.ok(
      approveBox && rejectBox && Math.abs(approveBox.y - rejectBox.y) <= 1,
      "Approval decisions share a row",
    );
    await capture("approval-dark");
    await approve.click();
    await expect
      .poll(
        async () =>
          (await snapshot()).items.find((item) => item.kind === "approval")
            ?.pending,
      )
      .toBe(false);
    result.checks.push("Approve once resumes the original scoped tool call");
    // A new approval can also be resolved from the original source, without an Inbox click.
    const conversation = await call(
      "workflowWrite",
      "create",
      { args: [project.id] },
      { projectId: project.id },
    );
    await call(
      "runsCommands",
      "start",
      {
        args: [
          {
            projectId: project.id,
            sessionId: conversation.id,
            content: sample.prompts.approval,
            selection,
          },
        ],
      },
      { projectId: project.id, sessionId: conversation.id },
    );
    await expect
      .poll(
        async () =>
          (await snapshot()).items.filter(
            (item) => item.pending && item.kind === "approval",
          ).length,
      )
      .toBe(1);
    const approvals = await call("toolsCatalog", "approvals");
    const pending = approvals.pending.find(
      (item) => item.sessionId === conversation.id,
    );
    assert.ok(pending, "Original tool source exposes the same approval");
    await call(
      "toolsManagement",
      "resolveApproval",
      { id: pending.id, allow: false },
      { projectId: project.id, sessionId: conversation.id },
    );
    await expect
      .poll(
        async () =>
          (await snapshot()).items.filter((item) => item.pending).length,
      )
      .toBe(0);
    result.checks.push(
      "Resolving the source request outside Inbox updates its history immediately",
    );
    await inbox.getByRole("tab", { name: /历史|History/ }).click();
    await page.locator(".yomni-inbox-item").first().focus();
    await page.keyboard.press("End");
    await expect(
      page.locator('.yomni-inbox-item[aria-current="true"]'),
    ).toHaveCount(1);
    await page.keyboard.press("ArrowUp");
    const historyRows = page.locator(".yomni-inbox-item");
    await expect(
      historyRows.nth((await historyRows.count()) - 2),
    ).toHaveAttribute("aria-current", "true");
    await search.fill("no-such-inbox-item");
    await expect(inbox).toContainText(/没有匹配的事项|No matching items/);
    await inbox.getByRole("button", { name: /清除筛选|Clear filters/ }).click();
    const filterFields = inbox.locator(".inbox-queue-filters");
    await expect(filterFields).toBeHidden();
    await filters.click();
    await expect(filterFields.getByRole("combobox")).toHaveCount(2);
    await expect(
      filterFields.getByRole("combobox", { name: /^(项目|Project)$/ }),
    ).toBeVisible();
    await filterFields
      .getByRole("combobox", { name: /^(来源|Source)$/ })
      .click();
    await capture("source-menu-dark");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await filters.click();
    await expect(filterFields).toBeHidden();
    result.checks.push(
      "Narrow detail/back navigation, keyboard list selection, search and source popup work",
    );
    await nativeServiceCall(page, "appearance", "setMode", { mode: "light" });
    await capture("history-light");
    const before = (await snapshot()).items
      .filter((item) => !item.pending && (item.read || item.resolvedAt))
      .map((item) => item.id);
    await page.reload();
    await page
      .locator('[data-workbench-id="yomni.notifications.inbox"]')
      .first()
      .click();
    await page
      .locator(".inbox-workbench")
      .getByRole("tab", { name: /历史|History/ })
      .click();
    await expect(page.locator(".yomni-inbox-item")).toHaveCount(before.length);
    await capture("history-after-reload");
    result.checks.push("Resolved history survives renderer reload");
    await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
    await page.reload();
    await page
      .locator('[data-workbench-id="yomni.notifications.inbox"]')
      .first()
      .click();
    await page
      .locator(".inbox-workbench")
      .getByRole("tab", { name: "History", exact: true })
      .click();
    await update.click();
    await capture("history-english");
    await detail.getByRole("button", { name: openConversationName }).click();
    await expect(page.locator(".composer textarea")).toBeVisible();
    result.checks.push(
      "English labels render and Open conversation returns to the original chat",
    );
  }
  result.passed = result.pageErrors.length === 0;
} catch (error) {
  result.failure = error.stack;
  if (page && !page.isClosed()) await capture("failure").catch(() => {});
  console.error(error);
  await writeFile(join(artifacts, "host.log"), logs.join(""));
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  if (process.env.YOMNI_INBOX_INTERACTIVE === "1" && page && !page.isClosed()) {
    console.log(`INBOX_INSPECT ${artifacts}`);
    for (;;) {
      try {
        await readFile(join(artifacts, "finish.json"));
        break;
      } catch {}
      await new Promise((done) => setTimeout(done, 500));
    }
  }
} finally {
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  await writeFile(join(artifacts, "host.log"), logs.join(""));
  if (page && !page.isClosed()) {
    await page
      .evaluate(async () => {
        const state = globalThis.__inboxAcceptance;
        if (state)
          await state.root({ operation: "dispose", mount: state.mount });
      })
      .catch(() => {});
    await app
      .evaluate(({ webContents }) => {
        for (const contents of webContents.getAllWebContents())
          contents.session.flushStorageData();
      })
      .catch(() => {});
    await page.goto("about:blank").catch(() => {});
    await new Promise((done) => setTimeout(done, 500));
  }
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {});
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  await auth.close();
}
console.log(JSON.stringify(result, null, 2));
if (!result.passed) process.exitCode = 1;
