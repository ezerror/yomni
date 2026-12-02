import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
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

const desktop = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const artifacts = join(desktop, "artifacts/desktop", `inbox-${Date.now()}`);
const profile = join(artifacts, "profile");
const workspace = join(artifacts, "workspace");
await mkdir(workspace, { recursive: true });
await mkdir(profile, { recursive: true });
await writeFile(
  join(workspace, "report.txt"),
  "Inbox local acceptance fixture.\n",
);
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
    const kind = /INBOX_CASE:(\w+)/.exec(content)?.[1] ?? "result";
    const answered = input.messages?.some((item) => item.role === "tool");
    const tool = kind === "question" ? "ask_user_question" : "filesystem_read";
    const advertised = input.tools?.map((item) => item.function?.name) ?? [];
    result.requests.push({ kind, answered, tools: advertised });
    const args =
      kind === "question"
        ? {
            questions: [
              {
                id: "format",
                title: "Choose the report format",
                options: [
                  { id: "md", title: "Markdown" },
                  { id: "html", title: "HTML" },
                ],
                skippable: false,
              },
              {
                id: "notes",
                title: "Notes for the report",
                options: [],
                freeText: true,
                skippable: false,
              },
            ],
          }
        : { path: "." };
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
        : { content: `Inbox ${kind} finished. The report is ready.` };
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
const responsive = process.env.YOMNI_INBOX_RESPONSIVE === "1";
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
const inspectQuestionDetail = async (inbox, name) => {
  const form = inbox.locator(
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

  const actions = inbox.locator(".yomni-inbox-detail-actions");
  const snooze = actions.getByRole("button", { name: snoozeName });
  const open = actions.getByRole("button", {
    name: /^(打开对话|Open conversation)$/,
  });
  const cancel = actions.getByRole("button", {
    name: /^(取消请求|Cancel request)$/,
  });
  await snooze.scrollIntoViewIfNeeded();
  await expect(actions.locator("button svg")).toHaveCount(0);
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
  const adjacentActions = await Promise.all([
    open.boundingBox(),
    cancel.boundingBox(),
  ]);
  for (const adjacent of adjacentActions) {
    assert.ok(adjacent, `${name}: adjacent detail action is visible`);
    assert.ok(
      Math.abs(trigger.height - adjacent.height) <= 1 &&
        Math.abs(trigger.center - adjacent.y - adjacent.height / 2) <= 1,
      `${name}: detail actions align on one row at the same height (${JSON.stringify({ trigger, adjacent })})`,
    );
  }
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
      toolbar: rect(".yomni-collection-toolbar"),
      search: rect(".yomni-collection-search"),
      filters: rect(".yomni-collection-filters"),
      body: rect(".inbox-body"),
      emptyIcon: rect(".yomni-collection-state-icon"),
      emptyTitle: rect(".yomni-collection-state strong"),
      list: rect(".yomni-collection-detail-list"),
      detail: rect(".yomni-collection-detail-pane"),
      detailHeading: rect(".yomni-inbox-detail-heading"),
      back: rect(".yomni-collection-detail-back"),
      listDateRights: [
        ...root.querySelectorAll(".yomni-inbox-item-meta > span:last-child"),
      ]
        .filter((date) => date.getClientRects().length)
        .map((date) => date.getBoundingClientRect().right),
    };
  });
  result.layouts ??= [];
  result.layouts.push({ name, ...metrics });
  assert.ok(metrics.overflow <= 1, `${name}: no horizontal page overflow`);
  assert.ok(
    Math.abs(metrics.title.x - metrics.toolbar.x) <= 1,
    `${name}: shared header/body baseline`,
  );
  assert.ok(
    metrics.tabIndicator &&
      Math.abs(
        metrics.tabIndicator.y +
          metrics.tabIndicator.height -
          (metrics.header.y + metrics.header.height),
      ) <= 1,
    `${name}: active tab underline sits on the header border`,
  );
  assert.ok(
    metrics.toolbar.x - metrics.workbench.x <= 41,
    `${name}: full-width workspace inset`,
  );
  assert.ok(
    metrics.search && metrics.filters,
    `${name}: search and filters are visible`,
  );
  if (Math.abs(metrics.search.y - metrics.filters.y) <= 1) {
    const gap = metrics.filters.x - (metrics.search.x + metrics.search.width);
    assert.ok(gap >= 0 && gap <= 16, `${name}: filters sit beside search`);
  }
  assert.ok(metrics.body.height > 150, `${name}: body uses remaining height`);
  if (empty) {
    const center =
      (metrics.emptyIcon.y + metrics.emptyTitle.y + metrics.emptyTitle.height) /
      2;
    assert.ok(
      Math.abs(center - metrics.body.y - metrics.body.height / 2) <= 4,
      `${name}: empty state centered in remaining body`,
    );
  } else if (metrics.body.width > 760) {
    assert.ok(
      metrics.list && metrics.detail,
      `${name}: list and detail visible together`,
    );
    assert.ok(
      metrics.list.width >= 260 && metrics.list.width <= 384,
      `${name}: bounded list width`,
    );
    const paneGap = metrics.detail.x - (metrics.list.x + metrics.list.width);
    assert.ok(
      paneGap >= 8 && paneGap <= 16,
      `${name}: space separates list and detail`,
    );
    assert.equal(
      metrics.listDateRights.length,
      3,
      `${name}: all rows have dates`,
    );
    assert.ok(
      Math.max(...metrics.listDateRights) -
        Math.min(...metrics.listDateRights) <=
        1,
      `${name}: dates align across pending and unread rows`,
    );
    assert.ok(
      metrics.detailHeading && metrics.detailHeading.x - metrics.detail.x <= 41,
      `${name}: reading content stays beside the list`,
    );
  } else {
    assert.ok(
      !metrics.list && metrics.detail,
      `${name}: narrow detail replaces the list`,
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
    [800, 600],
  ]) {
    await resizeNativeWorkbench(app, page, width, height);
    await inspectLayout(`${phase}-${width}x${height}`, phase === "empty");
  }
  await resizeNativeWorkbench(app, page, 1280, 900);
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  for (const [width, height] of [
    [1920, 1080],
    [800, 600],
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
    [800, 600, 1.25],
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
  const locale = process.env.YOMNI_INBOX_LOCALE;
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
    displayName: responsive
      ? "Inbox acceptance - Desktop architecture and reporting workspace"
      : "Inbox acceptance",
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
    tools: ["ask_user_question", "filesystem_read"],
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
            content: `INBOX_CASE:${kind}`,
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
  if (responsive) await layoutMatrix("populated");
  await capture("inbox-light");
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
    const inbox = page.locator(".inbox-workbench");
    const snapshot = () => call("notificationsQuery", "snapshot");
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
    await expect(page.locator(".yomni-inbox-detail")).toContainText(
      "The report is ready",
    );
    await capture("result-history-light");
    await inbox.getByRole("tab", { name: /待关注|Needs attention/ }).click();
    const question = page
      .locator(".yomni-inbox-item")
      .filter({ hasText: "Choose the report format" });
    await question.click();
    await inspectQuestionDetail(inbox, "wide light");
    await capture("question-light");
    await inspectSnoozeMenu(inbox, "snooze-menu-light");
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
    await expect(page.locator(".yomni-collection-detail-list")).toBeHidden();
    await inbox.getByRole("button", { name: /返回|Back/, exact: true }).click();
    await expect(question).toBeVisible();
    await capture("list-narrow-dark");
    await question.click();
    await inbox.getByRole("radio", { name: "Markdown", exact: true }).click();
    await page
      .locator(".inbox-workbench textarea")
      .fill("Keep the report concise.");
    await page.locator(".inbox-workbench textarea").press("Control+Enter");
    await expect(question).toHaveCount(0);
    await expect
      .poll(
        async () =>
          (await snapshot()).items.find((item) => item.kind === "question")
            ?.pending,
      )
      .toBe(false);
    result.checks.push("Batched question answers resume the real run");
    await resizeNativeWorkbench(app, page, 1280, 900);
    const approval = page
      .locator(".yomni-inbox-item")
      .filter({ hasText: /读取文件或目录|Read file/ });
    await approval.click();
    await capture("approval-dark");
    await inbox.getByRole("button", { name: /允许一次|Approve once/ }).click();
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
            content: "INBOX_CASE:approval",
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
    const search = inbox.getByRole("textbox", {
      name: /搜索收件箱|Search inbox/,
    });
    await search.fill("no-such-inbox-item");
    await expect(inbox).toContainText(/没有匹配的事项|No matching items/);
    await inbox.getByRole("button", { name: /清除筛选|Clear filters/ }).click();
    await inbox.getByRole("combobox").last().click();
    await capture("source-menu-dark");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);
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
    await page.locator(".yomni-inbox-item").first().click();
    await capture("history-english");
    await page
      .locator(".inbox-workbench")
      .getByRole("button", { name: "Open conversation", exact: true })
      .click();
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
