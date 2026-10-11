import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, rm, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join, sep } from "node:path";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { enableDefaultAgent } from "./agent-runtime.mjs";
import { makePdf, makeDocx } from "../attachment-files.ts";

const root = await mkdtemp(join(tmpdir(), "modera-project-canvas-"));
const data = join(root, "profile"),
  project = join(root, "project");
const artifacts = resolve(
  "artifacts/desktop/canvas",
  new Date().toISOString().replace(/[:.]/g, "-"),
);
await Promise.all([
  mkdir(data),
  mkdir(project),
  mkdir(artifacts, { recursive: true }),
]);
await writeFile(
  join(data, "projects.json"),
  JSON.stringify({
    activeId: "default",
    items: [
      {
        id: "default",
        name: "Canvas fixture",
        path: project,
        source: "builtin",
      },
    ],
  }),
);
const requests = [];
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const request = JSON.parse(body);
  requests.push(request);
  const hasAnswer = request.messages.some((message) => message.role === "tool");
  const roleRequest = JSON.stringify(request.messages).includes(
    "CANVAS_ROLE_POLICY",
  );
  const readFile =
    roleRequest &&
    hasAnswer &&
    !request.messages.some(
      (message) =>
        message.role === "tool" && message.tool_call_id === "role-file-read",
    );
  const fileMessage = request.messages.find(
    (message) =>
      message.role === "user" &&
      typeof message.content === "string" &&
      message.content.includes("Role evidence.txt"),
  );
  const files =
    readFile && fileMessage
      ? JSON.parse(
          fileMessage.content.slice(fileMessage.content.lastIndexOf("\n") + 1),
        )
      : [];
  const delta = files.length
    ? {
        tool_calls: [
          {
            index: 0,
            id: "role-file-read",
            type: "function",
            function: {
              name: "attachment_read",
              arguments: JSON.stringify({ attachmentId: files[0].id }),
            },
          },
        ],
      }
    : hasAnswer
      ? {
          content:
            "The selected evidence is verified. This is a natural-language answer.",
        }
      : {
          tool_calls: [
            {
              index: 0,
              id: `canvas-question-${requests.length}`,
              type: "function",
              function: {
                name: "ask_user_question",
                arguments: JSON.stringify({
                  question: "Keep the selected evidence?",
                  options: ["Keep", "Revise"],
                }),
              },
            },
          ],
        };
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(
    `data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let application,
  stage = "launch";
const watchdog = setTimeout(() => {
  application?.process().kill();
  console.error(`Timeout at ${stage}`);
  process.exit(1);
}, 120000);
watchdog.unref();
try {
  application = await electron.launch({
    args: [
      ...(process.env.MODERA_CANVAS_SOFTWARE === "1" ? ["--disable-gpu"] : []),
      resolve("core/tests/desktop/bootstrap.mjs"),
    ],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      MODERA_PLUGINS_DIR: bundledPluginPath(""),
      MODERA_DEFAULT_CONFIG: resolve("core/config/default.yml"),
      MODERA_TRUSTED_CORE_PLUGINS_DIR: bundledPluginPath(""),
      ELECTRON_RENDERER_URL: "",
    },
  });
  const log = (chunk) => {
    void appendFile(join(artifacts, "host.log"), chunk).catch(() => {});
  };
  application.process().stdout?.on("data", log);
  application.process().stderr?.on("data", log);
  const page = await application.firstWindow({ timeout: 20000 });
  page.setDefaultTimeout(15000);
  await expect(page.locator(".workspace")).toBeVisible();
  await enableDefaultAgent(application, page);
  const fixtureProfile = await page.evaluate(
    (baseUrl) =>
      window.modera.models.saveProfile({
        name: "Canvas fixture",
        protocol: "openai-chat",
        baseUrl,
        defaultModel: "test",
        models: ["test", "canvas-model"],
        apiKey: "test-only",
      }),
    `http://127.0.0.1:${server.address().port}/v1`,
  );
  await page.reload();
  await expect(page.locator(".workspace")).toBeVisible();
  await page.evaluate(async () => {
    for (const id of ["modera.interaction", "modera.canvas"]) {
      const ticket = await window.modera.plugins.prepareEnable(id, null, true);
      if (!ticket.ok) throw Error(JSON.stringify(ticket));
      const enabled = await window.modera.plugins.setEnabled(
        id,
        null,
        true,
        ticket.value.token,
      );
      if (!enabled.ok) throw Error(JSON.stringify(enabled));
    }
  });
  await expect(page.getByRole("group", { name: "会话视图" })).toHaveCount(0);
  const nav = page.getByRole("navigation", { name: "工作台导航" });
  await expect(
    nav.getByRole("button", { name: "思维画布", exact: true }),
  ).toHaveCount(1);
  await nav.getByRole("button", { name: "思维画布", exact: true }).click();
  await expect(
    page.locator(".workspace.native-conversation-view"),
  ).toBeVisible();
  const inspect = (script) =>
    application.evaluate(async ({ BrowserWindow }, code) => {
      for (const window of BrowserWindow.getAllWindows())
        for (const view of window.contentView.children) {
          if (
            !view.getVisible() ||
            !view.webContents?.getURL().startsWith("df-plugin-ui:")
          )
            continue;
          const canvas = await view.webContents
            .executeJavaScript("!!document.querySelector('.cv-native-map')")
            .catch(() => false);
          if (canvas) {
            let timeout;
            try {
              return await Promise.race([
                view.webContents.executeJavaScript(code),
                new Promise((_, reject) => {
                  timeout = setTimeout(
                    () => reject(new Error(`Canvas script stalled: ${code}`)),
                    4000,
                  );
                }),
              ]);
            } finally {
              clearTimeout(timeout);
            }
          }
        }
      return null;
    }, script);
  const snapshot = () => inspect("window.moderaPlugin.snapshot()");
  const record = (id) =>
    page.evaluate((value) => window.modera.conversations.get(value), id);
  const finishRun = async (id) => {
    const question = page.getByRole("region", {
      name: "Keep the selected evidence?",
      exact: true,
    });
    await expect
      .poll(async () => {
        const status = (await record(id)).value.run.status;
        return status === "running" && (await question.isVisible())
          ? "question"
          : status;
      })
      .toMatch(/^(completed|question)$/);
    if (await question.isVisible()) {
      await question.getByText("Keep", { exact: true }).click();
      await question
        .getByRole("button", { name: /提交|确认|Submit|Confirm/ })
        .last()
        .click();
    }
    await expect
      .poll(async () => (await record(id)).value.run.status)
      .toBe("completed");
  };
  const nodes = () =>
    application.evaluate(async ({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows())
        for (const view of window.contentView.children) {
          if (
            !view.getVisible() ||
            !view.webContents?.getURL().startsWith("df-plugin-ui:")
          )
            continue;
          const count = await view.webContents
            .executeJavaScript(
              "document.querySelector('.cv-native-map') ? document.querySelectorAll('.react-flow__node').length : null",
            )
            .catch(() => null);
          if (count !== null) return count;
        }
      return null;
    });
  const composer = page.locator(".composer-with-accessory textarea");
  const executionSettings = page.locator(".native-execution-settings");
  const openExecutionSettings = async () => {
    await page.getByRole("button", { name: "执行设置", exact: true }).click();
    await expect(executionSettings).toBeVisible();
  };
  const closeExecutionSettings = async () => {
    await executionSettings.locator(".mu-dialog-close").click();
    await expect(executionSettings).toHaveCount(0);
  };
  await expect(composer).toHaveCount(1);
  await expect(page.locator(".native-detail-shell")).toBeHidden();
  await expect(
    page.locator(".composer-with-accessory .empty-state"),
  ).toBeVisible();
  await composer.fill("Preserve empty canvas draft");
  await openExecutionSettings();
  await expect(executionSettings.locator(".selected-model")).toHaveText("test");
  await expect(executionSettings).toContainText("应用默认");
  await page.screenshot({
    path: join(artifacts, "empty-execution-settings.png"),
  });
  await closeExecutionSettings();
  await expect(composer).toHaveValue("Preserve empty canvas draft");
  await expect(
    page.locator(".composer-with-accessory .empty-state"),
  ).toBeVisible();
  await composer.fill("");
  await page.screenshot({ path: join(artifacts, "workbench-empty.png") });
  stage = "root";
  await composer.fill("Can context be polluted?");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(nodes, { timeout: 20000 }).toBe(1);
  await expect(composer).toBeDisabled();
  await expect(
    page.getByRole("button", { name: /排队|追加|引导|Queue|Steer/ }),
  ).toHaveCount(0);
  await expect(page.locator(".native-detail-shell")).toBeVisible();
  await expect(
    page.locator(".native-detail-shell textarea[aria-label='消息']"),
  ).toHaveCount(1);
  await expect(
    page.locator(".workspace > .composer-with-accessory"),
  ).toHaveCount(0);
  await expect(
    page.getByRole("region", {
      name: "Keep the selected evidence?",
      exact: true,
    }),
  ).toBeVisible();
  const rootState = await snapshot(),
    sourceId = rootState.conversation.sessionId;
  stage = "native-workspace-projection";
  const rootWorkspace = await page.evaluate(
    ({ projectId, sessionId }) =>
      window.modera.conversations.workspace(projectId, sessionId),
    { projectId: rootState.view.data.projectId, sessionId: sourceId },
  );
  assert.equal(rootWorkspace.ok, true);
  const expectedRootWorkspace =
    rootState.view.data.projectId === "independent"
      ? join(data, "conversation-workspaces", sourceId)
      : project;
  assert.equal(rootWorkspace.value.path, expectedRootWorkspace);
  assert.equal(
    rootWorkspace.value.source,
    rootState.view.data.projectId === "independent" ? "session" : "project",
  );
  await openExecutionSettings();
  await expect(
    executionSettings.locator(".native-execution-directory"),
  ).toContainText(expectedRootWorkspace);
  await expect(executionSettings.locator(".model-menu-trigger")).toBeDisabled();
  await page.screenshot({
    path: join(artifacts, "running-execution-settings.png"),
  });
  await closeExecutionSettings();
  const crossProjectWorkspace = await page.evaluate(
    ({ projectId, sessionId }) =>
      window.modera.conversations.workspace(projectId, sessionId),
    {
      projectId:
        rootState.view.data.projectId === "independent"
          ? "default"
          : "independent",
      sessionId: sourceId,
    },
  );
  assert.equal(crossProjectWorkspace.ok, false);
  const unknownWorkspace = await page.evaluate(
    (projectId) =>
      window.modera.conversations.workspace(
        projectId,
        "11111111-1111-4111-8111-111111111111",
      ),
    rootState.view.data.projectId,
  );
  assert.equal(unknownWorkspace.ok, false);
  const independentWorkspace = await page.evaluate(async () => {
    const created = await window.modera.conversations.create(null);
    if (!created.ok) throw Error(created.error.message);
    const workspace = await window.modera.conversations.workspace(
      "independent",
      created.value.id,
    );
    return { sessionId: created.value.id, workspace };
  });
  assert.equal(independentWorkspace.workspace.ok, true);
  assert.equal(independentWorkspace.workspace.value.source, "session");
  assert.ok(
    independentWorkspace.workspace.value.path.endsWith(
      independentWorkspace.sessionId,
    ),
  );
  assert.notEqual(independentWorkspace.workspace.value.path, project);
  await page.getByText("Keep", { exact: true }).click();
  await page
    .getByRole("button", { name: /提交|确认|Submit|Confirm/ })
    .last()
    .click();
  await expect
    .poll(async () => (await record(sourceId)).value.run.status)
    .toBe("completed");
  await expect(composer).toBeEnabled();
  const initial = (await record(sourceId)).value;
  stage = "followup";
  await composer.fill("What evidence should I check?");
  await composer.press("Enter");
  await expect.poll(nodes).toBe(2);
  await expect
    .poll(async () => (await record(sourceId)).value.run.status)
    .toBe("completed");
  stage = "selection-branch";
  await inspect(
    "document.querySelector('button[aria-label=\"查看完整会话\"]').click()",
  );
  await expect(page.locator(".native-detail-shell")).toBeVisible();
  await expect(composer).toBeEnabled();
  stage = "native-detail-resize";
  const detail = page.locator(".native-detail-shell");
  const handle = page.getByRole("separator", { name: "调整会话详情宽度" });
  await expect(handle).toBeVisible();
  const oldWidth = (await detail.boundingBox()).width;
  const grip = await handle.boundingBox();
  await handle.evaluate((element) => {
    window.__canvasResizeEvents = [];
    for (const name of [
      "pointerdown",
      "pointermove",
      "pointerup",
      "pointercancel",
      "lostpointercapture",
    ])
      element.addEventListener(name, (event) =>
        window.__canvasResizeEvents.push({
          name,
          x: event.clientX,
          primary: event.isPrimary,
          button: event.button,
        }),
      );
  });
  await expect
    .poll(() =>
      application.evaluate(
        ({ BrowserWindow }, point) =>
          BrowserWindow.getAllWindows().every((window) =>
            window.contentView.children.every((view) => {
              if (
                !view.getVisible() ||
                !view.webContents?.getURL().startsWith("df-plugin-ui:")
              )
                return true;
              const rect = view.getBounds();
              return (
                point.x < rect.x ||
                point.x >= rect.x + rect.width ||
                point.y < rect.y ||
                point.y >= rect.y + rect.height
              );
            }),
          ),
        { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 },
      ),
    )
    .toBe(true);
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await expect
    .poll(() =>
      application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every((window) =>
          window.contentView.children.every(
            (view) =>
              !view.webContents?.getURL().startsWith("df-plugin-ui:") ||
              !view.getVisible(),
          ),
        ),
      ),
    )
    .toBe(true);
  await page.mouse.move(grip.x - 45, grip.y + grip.height / 2, { steps: 8 });
  await page.mouse.up();
  await writeFile(
    join(artifacts, "resize-events.json"),
    JSON.stringify(
      await page.evaluate(() => window.__canvasResizeEvents),
      null,
      2,
    ),
  );
  await expect
    .poll(async () => (await detail.boundingBox()).width)
    .toBeGreaterThan(oldWidth + 20);
  const draggedWidth = (await detail.boundingBox()).width;
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await expect(detail).toBeHidden();
  await inspect(
    "document.querySelector('button[aria-label=\"查看完整会话\"]').click()",
  );
  await expect(detail).toBeVisible();
  assert.ok(Math.abs((await detail.boundingBox()).width - draggedWidth) < 2);
  await handle.focus();
  await handle.press("ArrowRight");
  await expect
    .poll(async () => (await detail.boundingBox()).width)
    .toBeLessThan(draggedWidth - 10);
  assert.equal(await composer.count(), 1);
  const savedWidth = await page.evaluate(() =>
    Object.keys(localStorage)
      .filter((key) => key.startsWith("modera.workbench.detail-width.v1:"))
      .map((key) => localStorage.getItem(key)),
  );
  assert.equal(savedWidth.length, 1);
  assert.ok(Number(savedWidth[0]) >= 360);
  await page.screenshot({ path: join(artifacts, "native-detail-resized.png") });
  const detailWindowBounds = await application.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(
      (item) => !item.isDestroyed(),
    );
    const bounds = window.getBounds(),
      minimum = window.getMinimumSize();
    window.setMinimumSize(360, 600);
    window.setSize(700, 760);
    return { bounds, minimum };
  });
  await expect(page.locator(".native-workbench")).toHaveAttribute(
    "data-native-detail-narrow",
    "true",
  );
  await expect(handle).toHaveCount(0);
  const narrowGeometry = await page.evaluate(() => {
    const parent = document
      .querySelector(".native-workbench")
      .getBoundingClientRect();
    const panel = document
      .querySelector(".native-detail-shell")
      .getBoundingClientRect();
    return {
      left: panel.left - parent.left,
      right: parent.right - panel.right,
      width: panel.width,
      parentWidth: parent.width,
    };
  });
  assert.ok(narrowGeometry.left >= 10 && narrowGeometry.right >= 10);
  assert.ok(narrowGeometry.width <= narrowGeometry.parentWidth - 20);
  await expect(composer).toBeVisible();
  await page.screenshot({ path: join(artifacts, "native-detail-narrow.png") });
  await application.evaluate(({ BrowserWindow }, saved) => {
    const window = BrowserWindow.getAllWindows().find(
      (item) => !item.isDestroyed(),
    );
    window.setBounds(saved.bounds);
    window.setMinimumSize(...saved.minimum);
  }, detailWindowBounds);
  await expect(handle).toBeVisible();
  await expect
    .poll(async () =>
      Math.abs((await detail.boundingBox()).width - Number(savedWidth[0])),
    )
    .toBeLessThan(2);
  await handle.dblclick();
  const expectedDefault = await page.evaluate(() =>
    Math.min(
      480,
      document.querySelector(".native-workbench").getBoundingClientRect()
        .width - 356,
    ),
  );
  await expect
    .poll(async () =>
      Math.abs((await detail.boundingBox()).width - expectedDefault),
    )
    .toBeLessThan(2);
  stage = "per-node-followup-drafts";
  const sourceUsers = (await record(sourceId)).value.messages.filter(
    (message) => message.role === "user",
  );
  const selectDraftNode = async (messageId) => {
    await inspect(
      `window.moderaPlugin.focusConversationMessage(${JSON.stringify(messageId)}, ${JSON.stringify(sourceId)}, 'select')`,
    );
    await expect(page.locator(".native-follow-source")).toContainText(
      sourceUsers.find((message) => message.id === messageId).content,
    );
  };
  await selectDraftNode(sourceUsers[0].id);
  await composer.fill("Draft for first question");
  await selectDraftNode(sourceUsers[1].id);
  await expect(composer).toHaveValue("");
  await composer.fill("Draft for second question");
  await selectDraftNode(sourceUsers[0].id);
  await expect(composer).toHaveValue("Draft for first question");
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await inspect(
    "document.querySelector('button[aria-label=\"查看完整会话\"]').click()",
  );
  await expect(composer).toHaveValue("Draft for first question");
  await composer.fill("");
  await selectDraftNode(sourceUsers[1].id);
  await expect(composer).toHaveValue("Draft for second question");
  await composer.fill("");
  await selectDraftNode(sourceUsers[0].id);
  await expect(composer).toHaveValue("");
  const nodeDraftKeys = await page.evaluate(() =>
    Object.keys(localStorage).filter((key) => key.includes(":node:")),
  );
  assert.equal(nodeDraftKeys.length, 0);
  assert.equal(
    (await record(sourceId)).value.messages.filter(
      (message) => message.role === "user",
    ).length,
    2,
  );
  stage = "selection-branch";
  await expect(async () => {
    await page
      .locator('[data-message-role="assistant"] .message-content')
      .first()
      .scrollIntoViewIfNeeded();
  }).toPass({ timeout: 5000 });
  await page.waitForTimeout(350);
  await page.evaluate(() => {
    const element = document.querySelector(
      '[data-message-role="assistant"] .message-content',
    );
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  });
  await page.getByRole("menuitem", { name: "解释选区", exact: true }).click();
  await expect.poll(nodes).toBe(3);
  const branchState = await snapshot(),
    branchId = branchState.conversation.sessionId;
  assert.notEqual(branchId, sourceId);
  const branch = (await record(branchId)).value;
  assert.match(
    branch.messages.filter((message) => message.role === "user").at(-1).content,
    /请解释这段内容/,
  );
  assert.equal(branch.branchedFrom.sessionId, sourceId);
  assert.ok(branch.branchedFrom.inheritedMessageCount > 0);
  assert.equal(
    (await record(sourceId)).value.messages.filter(
      (message) => message.role === "user",
    ).length,
    2,
  );
  assert.equal(branchState.view.data.projectId, rootState.view.data.projectId);
  await expect
    .poll(() =>
      inspect("document.querySelectorAll('.react-flow__edge').length"),
    )
    .toBe(2);
  await expect
    .poll(async () => (await record(branchId)).value.run.status)
    .toBe("completed");
  stage = "read-parent-and-branch";
  const rootUser = initial.messages.find((message) => message.role === "user");
  await inspect(
    `document.querySelector('[data-id="${sourceId}:${rootUser.id}"] h3').dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
  );
  await expect
    .poll(() =>
      page.evaluate(
        () => document.querySelector(".native-follow-source")?.textContent,
      ),
    )
    .toContain("Can context be polluted?");
  await expect(page.locator(".native-detail-shell")).toBeVisible();
  await expect
    .poll(async () => (await snapshot())?.conversation.sessionId)
    .toBe(sourceId);
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await inspect(
    `document.querySelector('[data-id="${sourceId}:${rootUser.id}"] h3').dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
  );
  await page.waitForTimeout(150);
  await expect(page.locator(".native-detail-shell")).toBeHidden();
  await inspect(
    `document.querySelector('[data-id="${sourceId}:${rootUser.id}"] button[aria-label="查看完整会话"]').click()`,
  );
  await expect(
    page.locator(`[data-message-id="${rootUser.id}"]`),
  ).toBeVisible();
  await composer.fill(
    "Explore this earlier answer without the later question.",
  );
  await expect.poll(nodes).toBe(3);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(nodes).toBe(4);
  const historicalState = await snapshot();
  const historical = (await record(historicalState.conversation.sessionId))
    .value;
  assert.equal(historical.branchedFrom.sessionId, sourceId);
  assert.equal(
    historical.messages.some(
      (message) => message.content === "What evidence should I check?",
    ),
    false,
  );
  await expect
    .poll(async () => (await record(historical.id)).value.run.status)
    .toBe("completed");
  const actualInput = requests.at(-1).messages;
  assert.equal(
    JSON.stringify(actualInput).includes("What evidence should I check?"),
    false,
  );
  stage = "reopen";
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await expect(page.locator(".native-detail-shell")).toBeHidden();
  await expect(composer).toBeHidden();
  await expect(
    page.locator(".workspace > .composer-with-accessory"),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "主页", exact: true }).click();
  await expect(page.getByRole("group", { name: "会话视图" })).toHaveCount(0);
  const sessions = await page.evaluate(
    (projectId) => window.modera.conversations.list(projectId),
    rootState.view.data.projectId,
  );
  assert.ok(JSON.stringify(sessions).includes(sourceId));
  assert.ok(JSON.stringify(sessions).includes(branchId));
  await nav.getByRole("button", { name: "思维画布", exact: true }).click();
  await expect.poll(nodes).toBe(4);
  await expect(page.locator(".native-detail-shell")).toBeHidden();
  await inspect(
    "document.querySelector('.react-flow__controls-fitview').click()",
  );
  await new Promise((resolve) => setTimeout(resolve, 500));
  await page.screenshot({
    path: join(artifacts, "workbench-native-process.png"),
  });
  const nativeImage = await application.evaluate(async ({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows())
      for (const view of window.contentView.children) {
        if (
          !view.getVisible() ||
          !view.webContents?.getURL().startsWith("df-plugin-ui:")
        )
          continue;
        const state = await view.webContents
          .executeJavaScript("window.moderaPlugin?.snapshot()")
          .catch(() => null);
        if (state?.view.data?.nativeConversation)
          return (await view.webContents.capturePage())
            .toPNG()
            .toString("base64");
      }
  });
  assert.ok(nativeImage);
  await writeFile(
    join(artifacts, "project-map-guest.png"),
    Buffer.from(nativeImage, "base64"),
  );
  stage = "minimap-navigation";
  await expect
    .poll(() =>
      inspect("document.querySelectorAll('.react-flow__minimap-node').length"),
    )
    .toBe(4);
  const beforeMinimap = await inspect(
    "document.querySelector('.react-flow__viewport').style.transform",
  );
  const beforeMinimapRequests = requests.length;
  await application.evaluate(async ({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows())
      for (const view of window.contentView.children) {
        if (
          !view.getVisible() ||
          !view.webContents?.getURL().startsWith("df-plugin-ui:")
        )
          continue;
        const point = await view.webContents.executeJavaScript(
          "(() => { const element=document.querySelector('.cv-native-map .react-flow__minimap svg'); if(!element)return null; const r=element.getBoundingClientRect(); return {x:Math.round(r.left+12),y:Math.round(r.top+12)}; })()",
        );
        if (!point) continue;
        view.webContents.sendInputEvent({ type: "mouseMove", ...point });
        view.webContents.sendInputEvent({
          type: "mouseDown",
          ...point,
          button: "left",
          clickCount: 1,
        });
        view.webContents.sendInputEvent({
          type: "mouseUp",
          ...point,
          button: "left",
          clickCount: 1,
        });
        return;
      }
    throw Error("Minimap surface unavailable");
  });
  await expect
    .poll(async () => {
      const value = await inspect(
        "document.querySelector('.react-flow__viewport').style.transform",
      );
      return !!value && value !== beforeMinimap;
    })
    .toBe(true);
  await expect.poll(nodes).toBe(4);
  assert.equal(requests.length, beforeMinimapRequests);
  await inspect(
    "document.querySelector('.react-flow__controls-fitview').click()",
  );
  stage = "node-search";
  const searchRequests = requests.length;
  await inspect(
    "document.querySelector('button[aria-label=\"搜索节点\"]').click()",
  );
  await expect
    .poll(() => inspect("!!document.querySelector('.cv-node-search input')"))
    .toBe(true);
  const searchFor = (query) =>
    inspect(
      `(() => { const input=document.querySelector('.cv-node-search input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(query)}); input.dispatchEvent(new Event('input',{bubbles:true})); input.focus(); })()`,
    );
  await searchFor("not-a-real-node");
  await expect
    .poll(() =>
      inspect(
        "document.querySelectorAll('.cv-node-search-results button').length",
      ),
    )
    .toBe(0);
  await searchFor("natural-language");
  await expect
    .poll(() =>
      inspect(
        "document.querySelectorAll('.cv-node-search-results button').length > 0",
      ),
    )
    .toBe(true);
  await searchFor("Can context be polluted?");
  await expect
    .poll(() =>
      inspect(
        "document.querySelectorAll('.cv-node-search-results button').length",
      ),
    )
    .toBe(1);
  const searchImage = await application.evaluate(async ({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows())
      for (const view of window.contentView.children) {
        if (
          !view.getVisible() ||
          !view.webContents?.getURL().startsWith("df-plugin-ui:")
        )
          continue;
        const point = await view.webContents.executeJavaScript(
          "(() => {const element=document.querySelector('.cv-node-search-results button');if(!element)return null;const r=element.getBoundingClientRect();return {x:Math.round(r.left+20),y:Math.round(r.top+20)};})()",
        );
        if (!point) continue;
        view.webContents.sendInputEvent({ type: "mouseMove", ...point });
        await view.webContents.executeJavaScript(
          "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))",
        );
        return (await view.webContents.capturePage())
          .toPNG()
          .toString("base64");
      }
  });
  assert.ok(searchImage);
  await writeFile(
    join(artifacts, "node-search.png"),
    Buffer.from(searchImage, "base64"),
  );
  await inspect(
    "document.querySelector('.cv-node-search input').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}))",
  );
  await expect
    .poll(() =>
      inspect(
        "document.activeElement?.closest('.cv-node-search-results') !== null",
      ),
    )
    .toBe(true);
  await application.evaluate(async ({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows())
      for (const view of window.contentView.children) {
        if (
          !view.getVisible() ||
          !view.webContents?.getURL().startsWith("df-plugin-ui:")
        )
          continue;
        if (
          !(await view.webContents.executeJavaScript(
            "!!document.querySelector('.cv-node-search')",
          ))
        )
          continue;
        const point = await view.webContents.executeJavaScript(
          "(() => {const r=document.querySelector('.cv-node-search-results button').getBoundingClientRect();return {x:Math.round(r.left+20),y:Math.round(r.top+20)};})()",
        );
        view.webContents.sendInputEvent({ type: "mouseMove", ...point });
        view.webContents.sendInputEvent({
          type: "mouseDown",
          ...point,
          button: "left",
          clickCount: 1,
        });
        view.webContents.sendInputEvent({
          type: "mouseUp",
          ...point,
          button: "left",
          clickCount: 1,
        });
        return;
      }
    throw Error("Search surface unavailable");
  });
  await expect(page.locator(".native-detail-shell")).toBeVisible();
  await expect(page.locator(".native-detail-shell")).toContainText(
    "Can context be polluted?",
  );
  await expect
    .poll(() =>
      inspect(
        `document.querySelector(${JSON.stringify(`[data-id="${sourceId}:${rootUser.id}"]`)})?.classList.contains('selected')`,
      ),
    )
    .toBe(true);
  assert.equal(requests.length, searchRequests);
  await expect.poll(nodes).toBe(4);
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await inspect(
    "document.querySelector('button[aria-label=\"搜索节点\"]').click()",
  );
  await searchFor("Can context be polluted?");
  await expect
    .poll(() =>
      inspect(
        "document.querySelectorAll('.cv-node-search-results button').length",
      ),
    )
    .toBe(1);
  await inspect(
    "document.querySelector('.cv-node-search input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))",
  );
  await expect(page.locator(".native-detail-shell")).toBeVisible();
  assert.equal(requests.length, searchRequests);
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  stage = "narrow-details";
  const originalBounds = await application.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    const bounds = window.getBounds();
    window.setMinimumSize(360, 600);
    window.setSize(560, 900);
    return bounds;
  });
  await expect(composer).toBeHidden();
  await inspect(
    "document.querySelector('button[aria-label=\"搜索节点\"]').click()",
  );
  await expect
    .poll(() => inspect("!!document.querySelector('.cv-node-search input')"))
    .toBe(true);
  await searchFor("Can context be polluted?");
  await expect
    .poll(() =>
      inspect(
        "document.querySelectorAll('.cv-node-search-results button').length",
      ),
    )
    .toBe(1);
  assert.equal(
    await inspect(
      "(() => {const r=document.querySelector('.cv-node-search').getBoundingClientRect();return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight;})()",
    ),
    true,
  );
  const narrowSearchImage = await application.evaluate(
    async ({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows())
        for (const view of window.contentView.children) {
          if (
            !view.getVisible() ||
            !view.webContents?.getURL().startsWith("df-plugin-ui:")
          )
            continue;
          const point = await view.webContents.executeJavaScript(
            "(() => {const element=document.querySelector('.cv-node-search-results button');if(!element)return null;const r=element.getBoundingClientRect();return {x:Math.round(r.left+20),y:Math.round(r.top+20)};})()",
          );
          if (!point) continue;
          view.webContents.sendInputEvent({ type: "mouseMove", ...point });
          await view.webContents.executeJavaScript(
            "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))",
          );
          return (await view.webContents.capturePage())
            .toPNG()
            .toString("base64");
        }
    },
  );
  assert.ok(narrowSearchImage);
  await writeFile(
    join(artifacts, "narrow-node-search.png"),
    Buffer.from(narrowSearchImage, "base64"),
  );
  await inspect(
    "document.querySelector('.cv-node-search .mu-dialog-close').click()",
  );
  await openExecutionSettings();
  assert.equal(
    await executionSettings.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return (
        rect.left >= 0 &&
        rect.right <= innerWidth &&
        rect.top >= 0 &&
        rect.bottom <= innerHeight
      );
    }),
    true,
  );
  await executionSettings.locator(".model-menu-trigger").click();
  await expect(
    executionSettings.locator(".mu-model-selector-popover"),
  ).toBeVisible();
  assert.equal(
    await executionSettings
      .locator(".mu-model-selector-popover")
      .evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return (
          rect.left >= 0 &&
          rect.right <= innerWidth &&
          rect.top >= 0 &&
          rect.bottom <= innerHeight
        );
      }),
    true,
  );
  await page.screenshot({
    path: join(artifacts, "narrow-execution-model-menu.png"),
  });
  await executionSettings.locator(".model-menu-trigger").click();
  await closeExecutionSettings();
  await page.getByRole("button", { name: "会话记录", exact: true }).click();
  await expect(page.locator(".native-detail-shell")).toBeVisible();
  await expect(composer).toBeVisible();
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  assert.equal(
    await page.evaluate(() => {
      const panel = document
        .querySelector(".native-detail-shell")
        .getBoundingClientRect();
      const footer = document
        .querySelector(".native-detail-footer")
        .getBoundingClientRect();
      return footer.top >= panel.top && footer.bottom <= panel.bottom + 1;
    }),
    true,
  );
  await page.screenshot({ path: join(artifacts, "narrow-native-details.png") });
  assert.equal(
    await page.evaluate(() =>
      Array.from(
        document.querySelectorAll(
          ".native-workbench > .topbar .mu-chat-toolbar-button",
        ),
      ).every((button) => button.getBoundingClientRect().height <= 36),
    ),
    true,
  );
  await composer.fill("Preserve this follow-up draft.");
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await expect(composer).toBeHidden();
  await page.getByRole("button", { name: "会话记录", exact: true }).click();
  await expect(composer).toHaveValue("Preserve this follow-up draft.");
  await composer.fill("");
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await application.evaluate(
    ({ BrowserWindow }, bounds) =>
      BrowserWindow.getAllWindows()[0].setBounds(bounds),
    originalBounds,
  );
  await expect(
    page.getByRole("button", { name: "添加已有会话", exact: true }),
  ).toHaveCount(1);
  assert.equal(
    await page
      .locator(".workspace.native-workbench")
      .evaluate((element) => element.scrollLeft),
    0,
  );
  await expect.poll(nodes).toBe(4);
  stage = "multiple-canvases";
  const nodeModel = (sessionId, messageId) =>
    inspect(
      `document.querySelector(${JSON.stringify(`[data-id="${sessionId}:${messageId}"] .cv-turn-model`)})?.textContent`,
    );
  await expect.poll(() => nodeModel(sourceId, rootUser.id)).toBe("test");
  const workbenchModel = page.locator(".native-workbench-model");
  await openExecutionSettings();
  await expect(workbenchModel).toBeVisible();
  await workbenchModel.locator(".model-menu-trigger").click();
  await workbenchModel.locator(".model-menu-row").first().click();
  await workbenchModel
    .locator(".model-options button")
    .filter({ hasText: "canvas-model" })
    .click();
  await expect(workbenchModel.locator(".selected-model")).toHaveText(
    "canvas-model",
  );
  await expect(
    page.getByRole("button", { name: "恢复默认模型", exact: true }),
  ).toBeVisible();
  await expect(executionSettings).toContainText("画布覆盖");
  await page.screenshot({
    path: join(artifacts, "canvas-execution-settings.png"),
  });
  await closeExecutionSettings();
  await expect.poll(() => nodeModel(sourceId, rootUser.id)).toBe("test");
  await page.getByRole("button", { name: "独立新问题", exact: true }).click();
  await expect(composer).toBeVisible();
  await composer.fill("An independent root in the existing canvas");
  await composer.press("Enter");
  await expect.poll(nodes).toBe(5);
  await expect
    .poll(async () =>
      (await snapshot())?.conversation?.messages.some(
        (message) =>
          message.role === "user" &&
          message.text === "An independent root in the existing canvas",
      ),
    )
    .toBe(true);
  const independentId = (await snapshot()).conversation.sessionId;
  assert.notEqual(independentId, historical.id);
  await expect(
    page.getByRole("region", {
      name: "Keep the selected evidence?",
      exact: true,
    }),
  ).toBeVisible();
  const independentStartup = (await record(independentId)).value.run;
  assert.equal(independentStartup.model, "canvas-model");
  await expect
    .poll(() => nodeModel(independentId, independentStartup.startMessageId))
    .toBe("canvas-model");
  await page.getByText("Keep", { exact: true }).click();
  await page
    .getByRole("button", { name: /提交|确认|Submit|Confirm/ })
    .last()
    .click();
  await expect
    .poll(async () => (await record(independentId)).value.run.status)
    .toBe("completed");
  assert.equal(requests.at(-1).model, "canvas-model");
  await expect
    .poll(() => nodeModel(independentId, independentStartup.startMessageId))
    .toBe("canvas-model");
  assert.equal(
    (await record(independentId)).value.messages.filter(
      (message) => message.role === "user",
    ).length,
    1,
  );
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  const originalCanvas = (await snapshot()).view.data.canvasId;
  await inspect(
    "document.querySelector('button[aria-label=\"新建画布\"]').click()",
  );
  await expect(
    page.locator(".workspace.native-conversation-empty"),
  ).toBeVisible();
  await expect(composer).toBeVisible();
  await expect(page.locator(".native-detail-shell")).toBeHidden();
  await expect(
    page.locator(".composer-with-accessory .selected-model"),
  ).toHaveText("test");
  await composer.fill("A separate canvas question");
  await composer.press("Enter");
  await expect.poll(nodes).toBe(1);
  const separateId = (await snapshot()).conversation.sessionId;
  assert.notEqual(separateId, historical.id);
  assert.notEqual(separateId, sourceId);
  await expect(
    page.getByRole("region", {
      name: "Keep the selected evidence?",
      exact: true,
    }),
  ).toBeVisible();
  await page.getByText("Keep", { exact: true }).click();
  await page
    .getByRole("button", { name: /提交|确认|Submit|Confirm/ })
    .last()
    .click();
  await expect
    .poll(async () => (await record(separateId)).value.run.status)
    .toBe("completed");
  assert.equal(requests.at(-1).model, "test");
  assert.equal(
    (await record(separateId)).value.messages.filter(
      (message) => message.role === "user",
    ).length,
    1,
  );
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await inspect(
    `window.moderaPlugin.action("canvas.select", JSON.stringify({canvasId:${JSON.stringify(originalCanvas)}}))`,
  );
  await expect.poll(nodes, { timeout: 20000 }).toBe(5);
  await expect.poll(() => nodeModel(sourceId, rootUser.id)).toBe("test");
  await expect
    .poll(() => nodeModel(independentId, independentStartup.startMessageId))
    .toBe("canvas-model");
  await openExecutionSettings();
  await expect(workbenchModel.locator(".selected-model")).toHaveText(
    "canvas-model",
  );
  await page.getByRole("button", { name: "恢复默认模型", exact: true }).click();
  await expect(workbenchModel.locator(".selected-model")).toHaveText("test");
  await expect(
    page.getByRole("button", { name: "恢复默认模型", exact: true }),
  ).toHaveCount(0);
  await expect(executionSettings).toContainText("应用默认");
  await closeExecutionSettings();
  await expect
    .poll(() => nodeModel(independentId, independentStartup.startMessageId))
    .toBe("canvas-model");
  stage = "custom-selection-followup";
  await inspect(
    `document.querySelector('[data-id="${sourceId}:${rootUser.id}"] button[aria-label="查看完整会话"]').click()`,
  );
  await expect(composer).toBeEnabled();
  await page
    .locator('[data-message-role="assistant"] .message-content')
    .first()
    .scrollIntoViewIfNeeded();
  await page.waitForTimeout(350);
  await page.evaluate(() => {
    const element = document.querySelector(
      '[data-message-role="assistant"] .message-content',
    );
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  });
  const callsBeforeDraft = requests.length;
  await page.getByRole("menuitem", { name: "带选区追问", exact: true }).click();
  await expect(composer).toHaveValue(/> The selected evidence is verified/);
  assert.equal(requests.length, callsBeforeDraft);
  await expect.poll(nodes).toBe(5);
  const selectedDraft = await composer.inputValue();
  await composer.fill(selectedDraft + "Which assumptions support this claim?");
  await composer.press("Enter");
  await expect.poll(nodes).toBe(6);
  const customId = (await snapshot()).conversation.sessionId;
  await expect
    .poll(async () => (await record(customId)).value.run.status)
    .toBe("completed");
  const custom = (await record(customId)).value;
  assert.equal(custom.branchedFrom.sessionId, sourceId);
  assert.match(
    custom.messages.filter((message) => message.role === "user").at(-1).content,
    /Which assumptions support this claim/,
  );
  assert.match(
    custom.messages.filter((message) => message.role === "user").at(-1).content,
    /> The selected evidence/,
  );
  stage = "node-reference-request";
  await page.getByRole("button", { name: "独立新问题", exact: true }).click();
  await composer.fill("@Can");
  await page
    .getByRole("option")
    .filter({ hasText: "Can context be polluted?" })
    .first()
    .click();
  await expect(page.locator(".composer-mentions pre")).toContainText(
    "The selected evidence is verified",
  );
  await composer.press("Enter");
  await expect(
    page
      .locator(".attachment-chip")
      .filter({ hasText: "Can context be polluted?" }),
  ).toBeVisible();
  await composer.fill("Compare the cited evidence");
  await composer.press("Enter");
  await expect.poll(nodes, { timeout: 20000 }).toBe(7);
  const referenceId = (await snapshot()).conversation.sessionId;
  const cited = (await record(referenceId)).value.messages
    .filter((message) => message.role === "user")
    .at(-1).content;
  assert.match(cited, /\[Context: Can context be polluted\?\]/);
  assert.match(cited, /Answer:\nThe selected evidence is verified/);
  assert.ok(
    requests.some((request) =>
      request.messages.some(
        (message) =>
          message.role === "user" &&
          typeof message.content === "string" &&
          message.content.includes("Compare the cited evidence") &&
          message.content.includes("Original answer") === false &&
          message.content.includes(
            "Answer:\nThe selected evidence is verified",
          ),
      ),
    ),
  );
  await expect(
    page.getByRole("region", {
      name: "Keep the selected evidence?",
      exact: true,
    }),
  ).toBeVisible();
  await page.getByText("Keep", { exact: true }).click();
  await page
    .getByRole("button", { name: /提交|确认|Submit|Confirm/ })
    .last()
    .click();
  await expect
    .poll(async () => (await record(referenceId)).value.run.status)
    .toBe("completed");
  stage = "reference-wire";
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await expect.poll(nodes).toBe(7);
  const independentUser = (await record(independentId)).value.messages.find(
    (message) => message.role === "user",
  );
  const endpoints = [
    `${sourceId}:${rootUser.id}`,
    `${independentId}:${independentUser.id}`,
  ];
  await inspect(
    "document.querySelector('.react-flow__controls-fitview').click()",
  );
  await expect
    .poll(() =>
      inspect(
        `(() => {const ids=${JSON.stringify(endpoints)};return ids.every(id=>{const r=document.querySelector('[data-id="'+id+'"] h3').getBoundingClientRect();return r.top>0&&r.bottom<innerHeight&&r.left>0&&r.right<innerWidth;});})()`,
      ),
    )
    .toBe(true);
  await application.evaluate(async ({ BrowserWindow }, ids) => {
    for (const window of BrowserWindow.getAllWindows())
      for (const view of window.contentView.children) {
        if (
          !view.getVisible() ||
          !view.webContents?.getURL().startsWith("df-plugin-ui:")
        )
          continue;
        const points = await view.webContents.executeJavaScript(
          `(() => { const ids=${JSON.stringify(ids)}; return ids.map((id,index) => {const element=document.querySelector('[data-id="'+id+'"] '+(index ? '.cv-turn h3' : '.react-flow__handle.source')); if(!element) return null; const rect=element.getBoundingClientRect();return {x:Math.round(rect.x+rect.width/2),y:Math.round(rect.y+rect.height/2)};}); })()`,
        );
        if (!points?.every(Boolean)) continue;
        const [start, end] = points;
        view.webContents.sendInputEvent({ type: "mouseMove", ...start });
        view.webContents.sendInputEvent({
          type: "mouseDown",
          ...start,
          button: "left",
          clickCount: 1,
        });
        for (let step = 1; step <= 12; step++) {
          view.webContents.sendInputEvent({
            type: "mouseMove",
            x: Math.round(start.x + ((end.x - start.x) * step) / 12),
            y: Math.round(start.y + ((end.y - start.y) * step) / 12),
            modifiers: ["leftButtonDown"],
          });
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        view.webContents.sendInputEvent({
          type: "mouseUp",
          ...end,
          button: "left",
          clickCount: 1,
        });
        return;
      }
    throw Error("Reference handles unavailable");
  }, endpoints);
  await expect
    .poll(async () => (await snapshot())?.view.data.references?.length, {
      timeout: 15000,
    })
    .toBe(1);
  const wired = (await snapshot()).view.data.references[0];
  assert.equal(wired.source, endpoints[0]);
  assert.equal(wired.target, endpoints[1]);
  stage = "wired-native-followup";
  await inspect(
    `document.querySelector('[data-id="${endpoints[1]}"] button[aria-label="查看完整会话"]').click()`,
  );
  await expect(composer).toBeEnabled();
  await expect
    .poll(async () => {
      const view = await page.evaluate(
        (projectId) =>
          window.modera.plugins.uiRequest({
            id: "modera.canvas.workbench",
            projectId,
            sessionId: "",
            locale: "zh-CN",
          }),
        rootState.view.data.projectId,
      );
      return view.conversationView.followupContexts?.length;
    })
    .toBe(1);
  await page.locator(".native-context-preview summary").click();
  await expect(page.locator(".native-context-preview pre")).toContainText(
    "Question:\nCan context be polluted?",
  );
  await page.locator(".native-context-preview summary").click();
  const viewportTransform = () =>
    inspect("document.querySelector('.react-flow__viewport').style.transform");
  await expect.poll(viewportTransform).toMatch(/^translate/);
  const viewportBeforeFollowup = await viewportTransform();
  assert.equal(typeof viewportBeforeFollowup, "string");
  await composer.fill("Use the connected evidence in this follow-up");
  await composer.press("Enter");
  await expect.poll(nodes, { timeout: 20000 }).toBe(8);
  await expect(
    page.getByRole("region", {
      name: "Keep the selected evidence?",
      exact: true,
    }),
  ).toBeVisible();
  assert.equal(
    requests.at(-1).messages.filter((message) => message.role === "user")
      .length,
    1,
  );
  assert.equal(
    requests.at(-1).messages.filter((message) => message.role === "tool")
      .length,
    0,
  );
  await page.getByText("Keep", { exact: true }).click();
  await page
    .getByRole("button", { name: /提交|确认|Submit|Confirm/ })
    .last()
    .click();
  await expect
    .poll(async () => (await record(independentId)).value.run.status)
    .toBe("completed");
  await expect
    .poll(viewportTransform, {
      message: "A follow-up must not reframe the canvas",
    })
    .toBe(viewportBeforeFollowup);
  const connected = (await record(independentId)).value.messages
    .filter((message) => message.role === "user")
    .at(-1).content;
  const connectedMessage = (await record(independentId)).value.messages
    .filter((message) => message.role === "user")
    .at(-1);
  assert.equal(connectedMessage.contextMode, "compiled");
  assert.equal(
    connectedMessage.contextInput,
    "Use the connected evidence in this follow-up",
  );
  assert.match(connected, /\[Context: An independent root/);
  assert.match(connected, /Question:\nCan context be polluted\?/);
  assert.ok(
    requests.some((request) =>
      request.messages.some(
        (message) =>
          message.role === "user" &&
          typeof message.content === "string" &&
          message.content.includes("Use the connected evidence") &&
          message.content.includes("Question:\nCan context be polluted?"),
      ),
    ),
  );
  stage = "reference-settings";
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await expect
    .poll(() =>
      inspect(
        "Array.from(document.querySelectorAll('.react-flow__edge')).some(element => element.getAttribute('data-id')?.startsWith('reference:') && element.querySelector('.react-flow__edge-interaction'))",
      ),
    )
    .toBe(true);
  await inspect(
    "(() => {const edge=Array.from(document.querySelectorAll('.react-flow__edge')).find(element => element.getAttribute('data-id')?.startsWith('reference:'));if(!edge)throw Error('Reference edge missing');edge.querySelector('.react-flow__edge-interaction').dispatchEvent(new MouseEvent('click',{bubbles:true}));})()",
  );
  await expect
    .poll(() =>
      inspect("!!document.querySelector('select[aria-label=\"引用范围\"]')"),
    )
    .toBe(true);
  await inspect(
    "(() => {const select=document.querySelector('select[aria-label=\"引用范围\"]');select.value='full';select.dispatchEvent(new Event('change',{bubbles:true}));})()",
  );
  await expect
    .poll(async () => (await snapshot()).view.data.references[0].depth)
    .toBe("full");
  await expect
    .poll(() =>
      inspect(
        "document.querySelector('select[aria-label=\"引用范围\"]')?.value === 'full' && document.querySelector('.cv-reference-tools input[type=checkbox]')?.disabled === false",
      ),
    )
    .toBe(true);
  await inspect(
    "document.querySelector('.cv-reference-tools input[type=checkbox]').click()",
  );
  await expect
    .poll(async () => (await snapshot()).view.data.references[0].excluded)
    .toBe(true);
  const excludedContext = await page.evaluate(
    async ({ projectId, canvasId, sessionId, messageId }) =>
      window.modera.composer.call({
        projectId,
        id: "modera.canvas.nodes",
        operation: "resolve",
        request: {
          locale: "en",
          query: "",
          resourceId: JSON.stringify({ canvasId, sessionId, messageId }),
        },
      }),
    {
      projectId: rootState.view.data.projectId,
      canvasId: originalCanvas,
      sessionId: independentId,
      messageId: independentUser.id,
    },
  );
  assert.equal(
    excludedContext.text.includes("Question:\nCan context be polluted?"),
    false,
  );
  await expect
    .poll(() =>
      inspect(
        "document.querySelector('button[aria-label=\"删除引用\"]')?.disabled === false && document.querySelector('select[aria-label=\"引用范围\"]')?.value === 'full'",
      ),
    )
    .toBe(true);
  await inspect(
    "document.querySelector('button[aria-label=\"删除引用\"]').click()",
  );
  await expect
    .poll(async () => (await snapshot()).view.data.references.length)
    .toBe(0);
  stage = "reference-undo-redo";
  const referenceHistoryRequests = requests.length;
  const editHistory = async (name) => {
    await expect
      .poll(() =>
        inspect(
          `document.querySelector('button[aria-label="${name}"]')?.disabled === false`,
        ),
      )
      .toBe(true);
    await inspect(
      `document.querySelector('button[aria-label="${name}"]').click()`,
    );
  };
  await editHistory("撤销");
  await expect
    .poll(async () => (await snapshot())?.view.data.references[0])
    .toEqual({
      source: `${sourceId}:${rootUser.id}`,
      target: `${independentId}:${independentUser.id}`,
      depth: "full",
      excluded: true,
    });
  await editHistory("撤销");
  await expect
    .poll(async () => (await snapshot())?.view.data.references[0]?.excluded)
    .toBe(false);
  const restoredContext = await page.evaluate(
    async ({ projectId, canvasId, sessionId, messageId }) =>
      window.modera.composer.call({
        projectId,
        id: "modera.canvas.nodes",
        operation: "resolve",
        request: {
          locale: "en",
          query: "",
          resourceId: JSON.stringify({ canvasId, sessionId, messageId }),
        },
      }),
    {
      projectId: rootState.view.data.projectId,
      canvasId: originalCanvas,
      sessionId: independentId,
      messageId: independentUser.id,
    },
  );
  assert.ok(
    restoredContext.text.includes("Question:\nCan context be polluted?"),
  );
  await editHistory("重做");
  await expect
    .poll(async () => (await snapshot())?.view.data.references[0]?.excluded)
    .toBe(true);
  await editHistory("重做");
  await expect
    .poll(async () => (await snapshot())?.view.data.references.length)
    .toBe(0);
  assert.equal(requests.length, referenceHistoryRequests);
  await expect.poll(nodes).toBe(8);
  stage = "blank-wire-continuation";
  await inspect(
    "document.querySelector('.react-flow__controls-fitview').click()",
  );
  const tail = (await record(independentId)).value.messages
    .filter((message) => message.role === "user")
    .at(-1);
  await application.evaluate(async ({ BrowserWindow }, sourceId) => {
    for (const window of BrowserWindow.getAllWindows())
      for (const view of window.contentView.children) {
        if (
          !view.getVisible() ||
          !view.webContents?.getURL().startsWith("df-plugin-ui:")
        )
          continue;
        const points = await view.webContents.executeJavaScript(
          `(() => {const handle=document.querySelector('[data-id="'+${JSON.stringify(sourceId)}+'"] .react-flow__handle.source');if(!handle)return null;const r=handle.getBoundingClientRect();for(let y=innerHeight-40;y>100;y-=80)for(let x=innerWidth-40;x>80;x-=100){const hit=document.elementFromPoint(x,y);if(hit?.classList.contains('react-flow__pane'))return [{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)},{x,y}];}return null;})()`,
        );
        if (!points) continue;
        const [start, end] = points;
        view.webContents.sendInputEvent({ type: "mouseMove", ...start });
        view.webContents.sendInputEvent({
          type: "mouseDown",
          ...start,
          button: "left",
          clickCount: 1,
        });
        for (let step = 1; step <= 12; step++) {
          view.webContents.sendInputEvent({
            type: "mouseMove",
            x: Math.round(start.x + ((end.x - start.x) * step) / 12),
            y: Math.round(start.y + ((end.y - start.y) * step) / 12),
            modifiers: ["leftButtonDown"],
          });
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        view.webContents.sendInputEvent({
          type: "mouseUp",
          ...end,
          button: "left",
          clickCount: 1,
        });
        return;
      }
    throw Error("Blank drop surface unavailable");
  }, `${independentId}:${tail.id}`);
  await expect(composer).toBeVisible();
  await expect
    .poll(async () => !!(await snapshot())?.view.data.pendingContinuation)
    .toBe(true);
  const pendingDrop = (await snapshot()).view.data.pendingContinuation;
  await expect.poll(nodes).toBe(8);
  await composer.evaluate((element) => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File(["Verified canvas evidence."], "Canvas evidence.txt", {
        type: "text/plain",
      }),
    );
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: transfer,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(
    page.getByRole("button", { name: "移除 Canvas evidence.txt", exact: true }),
  ).toBeVisible();
  await composer.fill("Continue at the dropped position");
  await composer.press("Enter");
  await expect.poll(nodes, { timeout: 20000 }).toBe(10);
  await finishRun(independentId);
  const droppedUser = (await record(independentId)).value.messages
    .filter((message) => message.role === "user")
    .at(-1);
  assert.equal(droppedUser.attachments[0].name, "Canvas evidence.txt");
  const extracted = await page.evaluate(
    (id) => window.modera.attachments.extract(id),
    droppedUser.attachments[0].id,
  );
  assert.equal(extracted.text, "Verified canvas evidence.");
  assert.equal(extracted.format, "text");
  assert.match(extracted.revision, /^[0-9a-f]{64}$/);
  assert.equal("path" in extracted.attachment, false);
  const documentFiles = [
    {
      name: "Native evidence.pdf",
      bytes: [...makePdf("Verified PDF evidence")],
    },
    {
      name: "Native evidence.docx",
      bytes: [...(await makeDocx("Verified Word evidence"))],
    },
  ];
  const parsedDocuments = await page.evaluate(async (files) => {
    const attachments = await window.modera.attachments.upload(
      files.map((file) => ({
        name: file.name,
        bytes: new Uint8Array(file.bytes),
      })),
    );
    const results = [];
    for (const attachment of attachments)
      results.push(await window.modera.attachments.extract(attachment.id));
    return results;
  }, documentFiles);
  assert.equal(parsedDocuments[0].text, "[Page 1]\nVerified PDF evidence");
  assert.equal(parsedDocuments[0].pages, 1);
  assert.equal(parsedDocuments[1].text, "Verified Word evidence\n\n");
  await expect
    .poll(() =>
      inspect("document.querySelector('.cv-material h3')?.textContent"),
    )
    .toBe("Canvas evidence.txt");
  stage = "native-material-reader";
  await inspect(
    "document.querySelector('.cv-material button[aria-label=\"阅读材料\"]').click()",
  );
  await expect
    .poll(() =>
      inspect("document.querySelector('.cv-material-reader pre')?.textContent"),
    )
    .toBe("Verified canvas evidence.");
  assert.equal(
    await inspect(
      "document.querySelector('.cv-material-reader')?.dataset.sourceRevision",
    ),
    extracted.revision,
  );
  assert.equal(
    await inspect(
      "document.querySelector('.cv-material-reader textarea') !== null",
    ),
    false,
  );
  await inspect(
    "document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))",
  );
  await expect
    .poll(() =>
      inspect("document.querySelector('.cv-material-reader') === null"),
    )
    .toBe(true);
  const droppedKey = `${independentId}:${droppedUser.id}`;
  await expect
    .poll(async () =>
      (await snapshot()).view.data.positions.find(
        (position) => position.id === droppedKey,
      ),
    )
    .toEqual({ id: droppedKey, x: pendingDrop.x, y: pendingDrop.y });
  assert.equal((await snapshot()).view.data.pendingContinuation, undefined);
  await expect
    .poll(() =>
      inspect(
        `(() => {const matrix=new DOMMatrixReadOnly(getComputedStyle(document.querySelector('[data-id="${droppedKey}"]')).transform);return Math.abs(matrix.m41-${pendingDrop.x})<0.02 && Math.abs(matrix.m42-${pendingDrop.y})<0.02;})()`,
      ),
    )
    .toBe(true);
  stage = "canvas-library";
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await inspect(
    "document.querySelector('.cv-canvas-manager > button').click()",
  );
  await expect
    .poll(() => inspect("!!document.querySelector('.cv-canvas-menu')"))
    .toBe(true);
  await inspect(
    "document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))",
  );
  await expect
    .poll(() => inspect("!!document.querySelector('.cv-canvas-menu')"))
    .toBe(false);
  await inspect(
    "document.querySelector('.cv-canvas-manager > button').click()",
  );
  await inspect(
    "document.querySelector('.react-flow__pane').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))",
  );
  await expect
    .poll(() => inspect("!!document.querySelector('.cv-canvas-menu')"))
    .toBe(false);
  await inspect(
    "document.querySelector('.cv-canvas-manager > button').click()",
  );
  await expect
    .poll(() => inspect("!!document.querySelector('.cv-canvas-menu')"))
    .toBe(true);
  await inspect(
    "Array.from(document.querySelectorAll('.cv-canvas-menu > button')).find(button=>button.textContent==='重命名').click()",
  );
  await inspect(
    "(() => {const input=document.querySelector('input[aria-label=\"画布名称\"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Research canvas');input.dispatchEvent(new Event('input',{bubbles:true}));})()",
  );
  await expect
    .poll(() =>
      inspect("document.querySelector('input[aria-label=\"画布名称\"]').value"),
    )
    .toBe("Research canvas");
  await inspect(
    "document.querySelector('.cv-canvas-menu form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))",
  );
  await expect
    .poll(async () => (await snapshot())?.view.data.canvasTitle)
    .toBe("Research canvas");
  stage = "canvas-library-archive";
  await inspect(
    "document.querySelector('.cv-canvas-manager > button').click()",
  );
  await expect
    .poll(() => inspect("!!document.querySelector('.cv-canvas-menu')"))
    .toBe(true);
  await inspect(
    "Array.from(document.querySelectorAll('.cv-canvas-menu > button')).find(button=>button.textContent==='归档').click()",
  );
  await expect
    .poll(async () => (await snapshot())?.view.data.canvasId)
    .not.toBe(originalCanvas);
  await expect
    .poll(async () => (await snapshot())?.conversation.sessionId)
    .toBe("");
  stage = "canvas-library-browse";
  await inspect(
    "document.querySelector('.cv-canvas-manager > button').click()",
  );
  await expect
    .poll(() => inspect("!!document.querySelector('.cv-canvas-menu')"))
    .toBe(true);
  assert.equal(
    await inspect(
      "Array.from(document.querySelectorAll('.cv-canvas-menu > button')).some(button=>button.textContent==='Research canvas')",
    ),
    false,
  );
  await application.evaluate(async ({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows())
      for (const view of window.contentView.children) {
        if (
          !view.getVisible() ||
          !view.webContents?.getURL().startsWith("df-plugin-ui:")
        )
          continue;
        view.webContents.on("console-message", (_event, level, message) =>
          console.error("Canvas console", level, message),
        );
        const point = await view.webContents.executeJavaScript(
          "(() => {const button=Array.from(document.querySelectorAll('.cv-canvas-menu > button')).find(button=>button.textContent==='全部画布');if(!button)return null;const r=button.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};})()",
        );
        if (!point) continue;
        view.webContents.sendInputEvent({ type: "mouseMove", ...point });
        view.webContents.sendInputEvent({
          type: "mouseDown",
          ...point,
          button: "left",
          clickCount: 1,
        });
        view.webContents.sendInputEvent({
          type: "mouseUp",
          ...point,
          button: "left",
          clickCount: 1,
        });
        return;
      }
    throw Error("Canvas library button unavailable");
  });
  stage = "canvas-library-open";
  await expect
    .poll(() => inspect("!!document.querySelector('.cv-canvas-library')"))
    .toBe(true);
  await inspect(
    "document.querySelectorAll('.cv-library-tabs button')[1].click()",
  );
  stage = "canvas-library-search";
  await expect
    .poll(() =>
      inspect("document.querySelector('.cv-library-list').textContent"),
    )
    .toContain("Research canvas");
  await inspect(
    "(() => {const input=document.querySelector('input[aria-label=\"搜索画布\"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'missing-topic');input.dispatchEvent(new Event('input',{bubbles:true}));})()",
  );
  await expect
    .poll(() =>
      inspect("document.querySelector('.cv-library-list').textContent"),
    )
    .toContain("没有匹配的画布");
  await inspect(
    "(() => {const input=document.querySelector('input[aria-label=\"搜索画布\"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Research');input.dispatchEvent(new Event('input',{bubbles:true}));})()",
  );
  await expect
    .poll(() => inspect("document.querySelectorAll('.cv-library-open').length"))
    .toBe(1);
  await expect
    .poll(() =>
      inspect("document.querySelector('.cv-library-list').textContent"),
    )
    .toContain("Research canvas");
  await inspect(
    "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))",
  );
  const capturePaintState = async (name) => {
    const readerPaint = await application.evaluate(
      async ({ BrowserWindow, app }) => {
        const windows = [];
        for (const window of BrowserWindow.getAllWindows())
          for (const view of window.contentView.children)
            if (
              view.getVisible() &&
              view.webContents?.getURL().startsWith("df-plugin-ui:")
            ) {
              const dom = await view.webContents.executeJavaScript(`(() => {
        const selectors = ['[role="dialog"]', '.mu-dialog-header', '.mu-dialog-body', '.cv-material-reader', '.cv-material-reader pre', '.cv-material-actions'];
        return {visibility: document.visibilityState, focused: document.hasFocus(), elements: selectors.map(selector => {
          const element = document.querySelector(selector); if (!element) return {selector, missing: true};
          const ancestors = []; for(let current=element;current;current=current.parentElement) {
            const style=getComputedStyle(current), rect=current.getBoundingClientRect();
            ancestors.push({tag:current.tagName, className:current.className, color:style.color, background:style.backgroundColor, opacity:style.opacity, display:style.display, visibility:style.visibility, transform:style.transform, contain:style.contain, contentVisibility:style.contentVisibility, zIndex:style.zIndex, bounds:{x:rect.x,y:rect.y,width:rect.width,height:rect.height}});
          }
          return {selector,text:element.textContent?.slice(0,500),ancestors};
        })};
      })()`);
              windows.push({
                visible: window.isVisible(),
                minimized: window.isMinimized(),
                focused: window.isFocused(),
                bounds: view.getBounds(),
                dom,
              });
            }
        return { gpu: app.getGPUFeatureStatus(), windows };
      },
    );
    await writeFile(
      join(artifacts, `${name}-paint.json`),
      JSON.stringify(readerPaint, null, 2),
    );
    await page.screenshot({ path: join(artifacts, `${name}-host.png`) });
  };
  await capturePaintState("canvas-library");
  const libraryImage = await application.evaluate(async ({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows())
      for (const view of window.contentView.children) {
        if (
          view.getVisible() &&
          view.webContents?.getURL().startsWith("df-plugin-ui:") &&
          (await view.webContents.executeJavaScript(
            "!!document.querySelector('.cv-canvas-library')",
          ))
        ) {
          await view.webContents.capturePage();
          await new Promise((resolve) => setTimeout(resolve, 250));
          return (await view.webContents.capturePage())
            .toPNG()
            .toString("base64");
        }
      }
  });
  assert.ok(libraryImage);
  await writeFile(
    join(artifacts, "canvas-library.png"),
    Buffer.from(libraryImage, "base64"),
  );
  stage = "canvas-library-restore";
  await inspect("document.querySelector('.cv-library-open').click()");
  await expect
    .poll(async () => (await snapshot())?.view.data.canvasId)
    .toBe(originalCanvas);
  await expect.poll(nodes).toBe(10);
  assert.equal(
    (await snapshot()).view.data.canvases.find(
      (canvas) => canvas.id === originalCanvas,
    ).archived,
    false,
  );
  assert.ok((await record(sourceId)).value.messages.length > 0);
  stage = "selection-linked-context";
  await inspect(
    `window.moderaPlugin.action('references.set', JSON.stringify({canvasId:${JSON.stringify(originalCanvas)},references:[{source:${JSON.stringify(endpoints[0])},target:${JSON.stringify(endpoints[1])},depth:'node',excluded:false}]}))`,
  );
  await inspect(
    `document.querySelector('[data-id="${endpoints[1]}"] button[aria-label="查看完整会话"]').click()`,
  );
  await expect(composer).toBeEnabled();
  await expect(
    page.locator(
      `[data-message-id="${endpoints[1].slice(independentId.length + 1)}"]`,
    ),
  ).toBeVisible();
  const expectedGraphTurns = (await record(independentId)).value.messages
    .filter((message) => message.role === "user")
    .map((message) => message.id)
    .sort();
  await expect
    .poll(async () =>
      (
        await page.evaluate(
          (projectId) =>
            window.modera.plugins.uiRequest({
              id: "modera.canvas.workbench",
              projectId,
              sessionId: "",
              locale: "zh-CN",
            }),
          rootState.view.data.projectId,
        )
      ).conversationView.followupContexts
        ?.filter((item) => item.sessionId === independentId)
        .map((item) => item.messageId)
        .sort(),
    )
    .toEqual(expectedGraphTurns);
  await page
    .locator('[data-message-role="assistant"] .message-content')
    .first()
    .scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    const element = document.querySelector(
      '[data-message-role="assistant"] .message-content',
    );
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  });
  await expect(
    page.getByRole("menu", { name: "选区操作", exact: true }),
  ).toBeVisible();
  const requestsBeforeEscape = requests.length;
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("menu", { name: "选区操作", exact: true }),
  ).toBeHidden();
  assert.equal(requests.length, requestsBeforeEscape);
  await page.evaluate(() => {
    const element = document.querySelector(
      '[data-message-role="assistant"] .message-content',
    );
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  });
  await expect(
    page.getByRole("menu", { name: "选区操作", exact: true }),
  ).toBeVisible();
  await page.evaluate(() =>
    document
      .querySelector(".native-detail-shell .message-content")
      .dispatchEvent(new Event("scroll", { bubbles: false })),
  );
  await expect(
    page.getByRole("menu", { name: "选区操作", exact: true }),
  ).toBeVisible();
  await page.getByRole("menuitem", { name: "解释选区", exact: true }).click();
  await expect.poll(nodes, { timeout: 20000 }).toBe(11);
  const selectedBranch = (await snapshot()).conversation.sessionId;
  await expect(
    page.getByRole("region", {
      name: "Keep the selected evidence?",
      exact: true,
    }),
  ).toBeVisible();
  assert.equal(
    requests.at(-1).messages.filter((message) => message.role === "user")
      .length,
    1,
  );
  await page.getByText("Keep", { exact: true }).click();
  await page
    .getByRole("button", { name: /提交|确认|Submit|Confirm/ })
    .last()
    .click();
  await expect
    .poll(async () => (await record(selectedBranch)).value.run.status)
    .toBe("completed");
  const selectedPrompt = (await record(selectedBranch)).value.messages
    .filter((message) => message.role === "user")
    .at(-1).content;
  assert.match(selectedPrompt, /请解释这段内容/);
  assert.match(selectedPrompt, /\[Context: An independent root/);
  assert.match(selectedPrompt, /Question:\nCan context be polluted\?/);
  assert.ok(
    JSON.stringify(requests.at(-1)).includes("[Context: An independent root"),
  );
  stage = "detail-draft-switching";
  const requestCountBeforeDrafts = requests.length;
  const selectedUser = (await record(selectedBranch)).value.messages
    .filter((message) => message.role === "user")
    .at(-1);
  await composer.fill("Unsent branch exploration");
  await inspect(
    `document.querySelector('[data-id="${sourceId}:${rootUser.id}"] h3').dispatchEvent(new MouseEvent('click',{bubbles:true}))`,
  );
  await expect(
    page.locator(`[data-message-id="${rootUser.id}"]`),
  ).toBeVisible();
  await expect(composer).toHaveValue("");
  await composer.fill("Unsent parent exploration");
  await expect.poll(nodes).toBe(11);
  await inspect(
    `document.querySelector('[data-id="${selectedBranch}:${selectedUser.id}"] h3').dispatchEvent(new MouseEvent('click',{bubbles:true}))`,
  );
  await expect(
    page.locator(`[data-message-id="${selectedUser.id}"]`),
  ).toBeVisible();
  await expect(composer).toHaveValue("Unsent branch exploration");
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await expect(page.locator(".native-detail-shell")).toBeHidden();
  await expect.poll(nodes).toBe(11);
  await inspect(
    `document.querySelector('[data-id="${selectedBranch}:${selectedUser.id}"] button[aria-label="查看完整会话"]').click()`,
  );
  await expect(page.locator(".native-detail-shell")).toBeVisible();
  await expect(composer).toHaveValue("Unsent branch exploration");
  await expect.poll(nodes).toBe(11);
  await inspect(
    `document.querySelector('[data-id="${sourceId}:${rootUser.id}"] h3').dispatchEvent(new MouseEvent('click',{bubbles:true}))`,
  );
  await expect(
    page.locator(`[data-message-id="${rootUser.id}"]`),
  ).toBeVisible();
  await expect(composer).toHaveValue("Unsent parent exploration");
  assert.equal(requests.length, requestCountBeforeDrafts);
  await expect.poll(nodes).toBe(11);
  stage = "attachment-linked-followup";
  const materialTarget = historical.messages
    .filter((message) => message.role === "user")
    .at(-1);
  const materialTargetKey = `${historical.id}:${materialTarget.id}`;
  await inspect(
    `window.moderaPlugin.action('references.set', JSON.stringify({canvasId:${JSON.stringify(originalCanvas)},references:[{source:${JSON.stringify(droppedKey)},target:${JSON.stringify(materialTargetKey)},depth:'node',excluded:false}]}))`,
  );
  await inspect(
    `document.querySelector('[data-id="${materialTargetKey}"] button[aria-label="查看完整会话"]').click()`,
  );
  await expect(
    page.locator(`[data-message-id="${materialTarget.id}"]`),
  ).toBeVisible();
  await expect
    .poll(async () =>
      (
        await page.evaluate(
          (projectId) =>
            window.modera.plugins.uiRequest({
              id: "modera.canvas.workbench",
              projectId,
              sessionId: "",
              locale: "zh-CN",
            }),
          rootState.view.data.projectId,
        )
      ).conversationView.followupContexts?.some(
        (item) =>
          item.messageId === materialTarget.id &&
          item.reference.revision !== "unavailable",
      ),
    )
    .toBe(true);
  await composer.fill("Use the actual linked material contents");
  await composer.press("Enter");
  await expect.poll(nodes, { timeout: 20000 }).toBe(12);
  await finishRun(historical.id);
  const materialPrompt = (await record(historical.id)).value.messages
    .filter((message) => message.role === "user")
    .at(-1).content;
  assert.match(materialPrompt, /Material: Canvas evidence.txt/);
  assert.match(materialPrompt, /Verified canvas evidence\./);
  assert.match(
    materialPrompt,
    new RegExp(`Source revision: ${extracted.revision}`),
  );
  assert.ok(
    JSON.stringify(requests.at(-1)).includes("Verified canvas evidence."),
  );
  stage = "attachment-revision-rejection";
  await page.getByRole("button", { name: "独立新问题", exact: true }).click();
  await composer.fill("@Continue");
  await page
    .getByRole("option")
    .filter({
      has: page.getByText("Continue at the dropped position", { exact: true }),
    })
    .first()
    .click();
  await expect(page.locator(".composer-mentions pre")).toContainText(
    "Verified canvas evidence.",
  );
  await composer.press("Enter");
  await expect(
    page
      .locator(".attachment-chip")
      .filter({ hasText: "Continue at the dropped position" }),
  ).toBeVisible();
  const nativeAttachmentPath = resolve(
    data,
    "attachments",
    droppedUser.attachments[0].id,
    "data",
  );
  assert.ok(nativeAttachmentPath.startsWith(resolve(data) + sep));
  assert.match(droppedUser.attachments[0].id, /^[0-9a-f-]{36}$/);
  await writeFile(nativeAttachmentPath, "Modified canvas evidence.");
  const updatedMaterial = await page.evaluate(
    (id) => window.modera.attachments.extract(id),
    droppedUser.attachments[0].id,
  );
  assert.notEqual(updatedMaterial.revision, extracted.revision);
  assert.equal(updatedMaterial.text, "Modified canvas evidence.");
  const requestsBeforeChangedSource = requests.length;
  await composer.fill("Do not send a stale material reference");
  await composer.press("Enter");
  await expect(page.locator(".native-detail-shell .run-error")).toContainText(
    "已变化",
  );
  await expect(composer).toHaveValue("Do not send a stale material reference");
  await expect(
    page
      .locator(".attachment-chip")
      .filter({ hasText: "Continue at the dropped position" }),
  ).toBeVisible();
  assert.equal(requests.length, requestsBeforeChangedSource);
  await expect.poll(nodes).toBe(12);
  stage = "native-display-history";
  const beforeMove = (await snapshot()).view.data.positions;
  const oldMaterialPosition = beforeMove.find(
    (position) => position.id === droppedKey,
  );
  const movedPosition = {
    ...oldMaterialPosition,
    x: oldMaterialPosition.x + 55,
    y: oldMaterialPosition.y + 35,
  };
  const movedPositions = beforeMove.map((position) =>
    position.id === droppedKey ? movedPosition : position,
  );
  await inspect(
    `window.moderaPlugin.action('positions.scoped',JSON.stringify({canvasId:${JSON.stringify(originalCanvas)},value:${JSON.stringify(movedPositions)}}))`,
  );
  const displayedPositionMatches = (position) =>
    inspect(
      `(() => {const m=new DOMMatrixReadOnly(getComputedStyle(document.querySelector('[data-id="${droppedKey}"]')).transform);return Math.abs(m.m41-${position.x})<0.02 && Math.abs(m.m42-${position.y})<0.02;})()`,
    );
  await expect.poll(() => displayedPositionMatches(movedPosition)).toBe(true);
  await expect
    .poll(() =>
      inspect(
        "document.querySelector('button[aria-label=\"撤销\"]')?.disabled === false",
      ),
    )
    .toBe(true);
  await inspect(
    "document.querySelector('button[aria-label=\"撤销\"]').click()",
  );
  await expect
    .poll(() => displayedPositionMatches(oldMaterialPosition))
    .toBe(true);
  assert.deepEqual((await snapshot()).view.data.positions, beforeMove);
  await expect
    .poll(() =>
      inspect(
        "document.querySelector('button[aria-label=\"重做\"]')?.disabled === false",
      ),
    )
    .toBe(true);
  await inspect(
    "document.querySelector('button[aria-label=\"重做\"]').click()",
  );
  await expect.poll(() => displayedPositionMatches(movedPosition)).toBe(true);
  assert.deepEqual((await snapshot()).view.data.positions, movedPositions);
  await inspect(
    "document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'z',ctrlKey:true,bubbles:true,cancelable:true}))",
  );
  await expect
    .poll(() => displayedPositionMatches(oldMaterialPosition))
    .toBe(true);
  await expect
    .poll(() =>
      inspect(
        "document.querySelector('button[aria-label=\"重做\"]')?.disabled === false",
      ),
    )
    .toBe(true);
  const inputShortcutHandled = await inspect(
    "(() => {const input=document.createElement('textarea');document.body.append(input);const e=new KeyboardEvent('keydown',{key:'z',ctrlKey:true,shiftKey:true,bubbles:true,cancelable:true});input.dispatchEvent(e);input.remove();return e.defaultPrevented;})()",
  );
  assert.equal(inputShortcutHandled, false);
  assert.deepEqual((await snapshot()).view.data.positions, beforeMove);
  await inspect(
    "document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'z',ctrlKey:true,shiftKey:true,bubbles:true,cancelable:true}))",
  );
  await expect.poll(() => displayedPositionMatches(movedPosition)).toBe(true);
  assert.equal(requests.length, requestsBeforeChangedSource);
  await expect.poll(nodes).toBe(12);
  stage = "standalone-material-service";
  const standaloneFiles = [
    {
      name: "Independent material.txt",
      bytes: Buffer.from("Independent material evidence."),
    },
    {
      name: "Independent material.pdf",
      bytes: makePdf("Independent PDF material"),
    },
    {
      name: "Independent material.docx",
      bytes: await makeDocx("Independent DOCX material"),
    },
  ];
  const standalone = await inspect(
    `window.moderaPlugin.materials.upload([${standaloneFiles.map((file) => `{name:${JSON.stringify(file.name)},bytes:new Uint8Array(${JSON.stringify([...file.bytes])})}`).join(",")}])`,
  );
  assert.equal(standalone.length, 3);
  const resolvedStandalone = await inspect(
    `window.moderaPlugin.materials.resolve(${JSON.stringify(standalone.map((file) => file.id))})`,
  );
  assert.deepEqual(resolvedStandalone, standalone);
  for (const [index, expected] of [
    "Independent material evidence.",
    "Independent PDF material",
    "Independent DOCX material",
  ].entries()) {
    const result = await inspect(
      `window.moderaPlugin.materials.extract(${JSON.stringify(standalone[index].id)})`,
    );
    assert.ok(result.text.includes(expected));
    assert.match(result.revision, /^[a-f0-9]{64}$/);
    assert.equal(Object.hasOwn(result.attachment, "path"), false);
  }
  const foreignMaterialError = await inspect(
    `window.moderaPlugin.materials.extract(${JSON.stringify(droppedUser.attachments[0].id)}).then(()=>null,error=>String(error))`,
  );
  assert.ok(foreignMaterialError.includes("scope"));
  const forgedScopeError = await inspect(
    `window.moderaPlugin.materials.upload([{name:'forged.txt',bytes:new Uint8Array([65]),projectId:'foreign'}]).then(()=>null,error=>String(error))`,
  );
  assert.ok(forgedScopeError.includes("Unrecognized"));
  assert.equal(requests.length, requestsBeforeChangedSource);
  await expect.poll(nodes).toBe(12);
  stage = "empty-canvas-material-drop";
  const emptyMaterialCanvas = await page.evaluate(
    (projectId) =>
      window.modera.plugins.uiRequest({
        id: "modera.canvas.workbench",
        projectId,
        sessionId: "",
        locale: "zh-CN",
        action: {
          id: "canvas.create",
          value: JSON.stringify({ title: "Material canvas" }),
        },
      }),
    rootState.view.data.projectId,
  );
  await page.evaluate(
    ({ projectId, canvasId }) =>
      window.modera.plugins.uiRequest({
        id: "modera.canvas.workbench",
        projectId,
        sessionId: "",
        locale: "zh-CN",
        action: {
          id: "materials.auto",
          value: JSON.stringify({ canvasId, enabled: false }),
        },
      }),
    {
      projectId: rootState.view.data.projectId,
      canvasId: emptyMaterialCanvas.data.canvasId,
    },
  );
  await expect(
    page.locator(".workspace.native-conversation-empty"),
  ).toBeVisible();
  await page.evaluate(() => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File(["Empty canvas material evidence."], "Start from material.txt", {
        type: "text/plain",
      }),
    );
    document
      .querySelector(".workspace.native-workbench")
      .dispatchEvent(
        new DragEvent("drop", {
          dataTransfer: transfer,
          bubbles: true,
          cancelable: true,
        }),
      );
  });
  await expect(
    page.locator(".workspace.native-conversation-empty"),
  ).toHaveCount(0);
  await expect.poll(nodes).toBe(1);
  await expect
    .poll(() =>
      inspect("document.querySelector('.cv-material h3')?.textContent"),
    )
    .toBe("Start from material.txt");
  const firstMaterialState = await snapshot();
  assert.equal(
    firstMaterialState.view.data.canvasId,
    emptyMaterialCanvas.data.canvasId,
  );
  assert.equal(firstMaterialState.view.data.transcripts.length, 0);
  assert.deepEqual(
    firstMaterialState.view.data.materials.map((item) => ({
      x: item.x,
      y: item.y,
    })),
    [{ x: 0, y: 0 }],
  );
  await inspect(
    "document.querySelector('.cv-material button[aria-label=\"阅读材料\"]').click()",
  );
  await expect
    .poll(() =>
      inspect("document.querySelector('.cv-material-reader pre')?.textContent"),
    )
    .toBe("Empty canvas material evidence.");
  await inspect(
    "document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))",
  );
  await expect
    .poll(() =>
      inspect("document.querySelector('.cv-material-reader') === null"),
    )
    .toBe(true);
  stage = "populated-canvas-material-drop";
  await inspect(
    `(() => {const transfer=new DataTransfer();${standaloneFiles
      .slice(1)
      .map(
        (file) =>
          `transfer.items.add(new File([new Uint8Array(${JSON.stringify([...file.bytes])})],${JSON.stringify(file.name)}));`,
      )
      .join(
        "",
      )}document.querySelector('.react-flow__pane').dispatchEvent(new DragEvent('drop',{dataTransfer:transfer,bubbles:true,cancelable:true,clientX:700,clientY:600}));})()`,
  );
  await expect.poll(nodes).toBe(3);
  await expect
    .poll(() =>
      inspect(
        "Array.from(document.querySelectorAll('.cv-material h3')).map(node=>node.textContent).join('|')",
      ),
    )
    .toContain("Independent material.docx");
  const materialCanvasState = await snapshot();
  assert.equal(materialCanvasState.view.data.materials.length, 3);
  assert.equal(materialCanvasState.view.data.transcripts.length, 0);
  assert.ok(
    Math.abs(
      materialCanvasState.view.data.materials[2].x -
        materialCanvasState.view.data.materials[1].x -
        340,
    ) < 0.000001,
  );
  for (const material of materialCanvasState.view.data.materials)
    await expect
      .poll(() =>
        inspect(
          `(() => {const node=document.querySelector('[data-id="standalone:${material.attachmentId}"]'),m=new DOMMatrixReadOnly(getComputedStyle(node).transform);return Math.abs(m.m41-${material.x})<0.02 && Math.abs(m.m42-${material.y})<0.02;})()`,
        ),
      )
      .toBe(true);
  for (const [name, expected] of [
    ["Independent material.pdf", "Independent PDF material"],
    ["Independent material.docx", "Independent DOCX material"],
  ]) {
    await inspect(
      `Array.from(document.querySelectorAll('.cv-material')).find(card=>card.querySelector('h3').textContent===${JSON.stringify(name)}).querySelector('button').click()`,
    );
    await expect
      .poll(() =>
        inspect(
          "document.querySelector('.cv-material-reader pre')?.textContent",
        ),
      )
      .toContain(expected);
    await inspect(
      "document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))",
    );
    await expect
      .poll(() =>
        inspect("document.querySelector('.cv-material-reader') === null"),
      )
      .toBe(true);
  }
  await page.evaluate(
    ({ projectId, canvasId }) =>
      window.modera.plugins.uiRequest({
        id: "modera.canvas.workbench",
        projectId,
        sessionId: "",
        locale: "zh-CN",
        action: { id: "canvas.select", value: JSON.stringify({ canvasId }) },
      }),
    { projectId: rootState.view.data.projectId, canvasId: originalCanvas },
  );
  await expect.poll(nodes).toBe(12);
  await page.evaluate(
    ({ projectId, canvasId }) =>
      window.modera.plugins.uiRequest({
        id: "modera.canvas.workbench",
        projectId,
        sessionId: "",
        locale: "zh-CN",
        action: { id: "canvas.select", value: JSON.stringify({ canvasId }) },
      }),
    {
      projectId: rootState.view.data.projectId,
      canvasId: materialCanvasState.view.data.canvasId,
    },
  );
  await expect.poll(nodes).toBe(3);
  assert.deepEqual(
    (await snapshot()).view.data.materials,
    materialCanvasState.view.data.materials,
  );
  assert.equal(requests.length, requestsBeforeChangedSource);
  await inspect(
    "document.querySelector('.react-flow__controls-fitview').click()",
  );
  await expect
    .poll(() =>
      inspect(
        "(() => {const nodes=Array.from(document.querySelectorAll('.react-flow__node'));return nodes.length===3 && nodes.every(node=>{const r=node.getBoundingClientRect();return r.left>=0 && r.top>=0 && r.right<=innerWidth && r.bottom<=innerHeight;});})()",
      ),
    )
    .toBe(true);
  await inspect(
    "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))",
  );
  const materialCanvasImage = await application.evaluate(
    async ({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows())
        for (const view of window.contentView.children) {
          if (
            view.getVisible() &&
            view.webContents?.getURL().startsWith("df-plugin-ui:") &&
            (await view.webContents.executeJavaScript(
              "document.querySelectorAll('.cv-material').length === 3",
            ))
          ) {
            await view.webContents.capturePage();
            await new Promise((resolve) => setTimeout(resolve, 250));
            return (await view.webContents.capturePage())
              .toPNG()
              .toString("base64");
          }
        }
    },
  );
  assert.ok(materialCanvasImage);
  await writeFile(
    join(artifacts, "standalone-material-canvas.png"),
    Buffer.from(materialCanvasImage, "base64"),
  );
  const removedMaterialId =
    materialCanvasState.view.data.materials[0].attachmentId;
  await inspect(
    `document.querySelector('[data-id="standalone:${removedMaterialId}"] button[aria-label="移出画布"]').click()`,
  );
  await expect.poll(nodes).toBe(2);
  const preservedSource = await inspect(
    `window.moderaPlugin.materials.extract(${JSON.stringify(removedMaterialId)})`,
  );
  assert.equal(preservedSource.text, "Empty canvas material evidence.");
  assert.equal(requests.length, requestsBeforeChangedSource);
  stage = "standalone-material-native-request";
  for (const [index, name, evidence] of [
    [0, "Independent material.pdf", "Independent PDF material"],
    [1, "Independent material.docx", "Independent DOCX material"],
  ]) {
    await page.getByRole("button", { name: "独立新问题", exact: true }).click();
    await composer.fill("@Independent");
    await page
      .getByRole("option")
      .filter({ has: page.getByText(name, { exact: true }) })
      .first()
      .click();
    await expect(page.locator(".composer-mentions pre")).toContainText(
      evidence,
    );
    await composer.press("Enter");
    await expect(
      page.locator(".attachment-chip").filter({ hasText: name }),
    ).toBeVisible();
    await composer.fill(`Analyze independent material ${index + 1}`);
    await composer.press("Enter");
    await expect.poll(nodes).toBe(3 + index);
    await expect
      .poll(async () => {
        const state = await snapshot(),
          id = state?.conversation?.sessionId;
        const conversation = id ? await record(id) : undefined;
        return !!conversation?.value?.messages.some(
          (message) =>
            message.role === "user" &&
            message.content.startsWith(
              `Analyze independent material ${index + 1}`,
            ),
        );
      })
      .toBe(true);
    await expect(
      page.getByRole("region", {
        name: "Keep the selected evidence?",
        exact: true,
      }),
    ).toBeVisible();
    const nativeId = (await snapshot()).conversation.sessionId;
    const nativePrompt = (await record(nativeId)).value.messages
      .filter((message) => message.role === "user")
      .at(-1).content;
    assert.ok(nativePrompt.includes(evidence));
    assert.ok(nativePrompt.includes(`Material: ${name}`));
    assert.match(nativePrompt, /Source revision: [a-f0-9]{64}/);
    assert.ok(JSON.stringify(requests.at(-1)).includes(evidence));
    await expect(
      page.getByRole("region", {
        name: "Keep the selected evidence?",
        exact: true,
      }),
    ).toBeVisible();
    await page.getByText("Keep", { exact: true }).click();
    await page
      .getByRole("button", { name: /提交|确认|Submit|Confirm/ })
      .last()
      .click();
    await expect
      .poll(async () => (await record(nativeId)).value.run.status)
      .toBe("completed");
    assert.equal(
      (await snapshot()).view.data.canvasId,
      materialCanvasState.view.data.canvasId,
    );
  }
  stage = "standalone-material-removed-reference-rejection";
  await page.getByRole("button", { name: "独立新问题", exact: true }).click();
  await composer.fill("@Independent");
  await page
    .getByRole("option")
    .filter({
      has: page.getByText("Independent material.pdf", { exact: true }),
    })
    .first()
    .click();
  await expect(page.locator(".composer-mentions pre")).toContainText(
    "Independent PDF material",
  );
  await composer.press("Enter");
  const referencedPdfId =
    materialCanvasState.view.data.materials[1].attachmentId;
  await inspect(
    `document.querySelector('[data-id="standalone:${referencedPdfId}"] button[aria-label="移出画布"]').click()`,
  );
  await expect.poll(nodes).toBe(3);
  const beforeRemovedSend = requests.length;
  await composer.fill("Do not send removed independent material");
  await composer.press("Enter");
  await expect(page.locator(".native-detail-shell .run-error")).toContainText(
    "unavailable",
  );
  await expect(composer).toHaveValue(
    "Do not send removed independent material",
  );
  assert.equal(requests.length, beforeRemovedSend);
  assert.equal((await snapshot()).view.data.transcripts.length, 2);
  stage = "material-summary-draft-protection";
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  const summaryMaterialId =
    materialCanvasState.view.data.materials[2].attachmentId;
  await inspect(
    `document.querySelector('[data-id="standalone:${summaryMaterialId}"] button[aria-label="阅读材料"]').click()`,
  );
  await expect
    .poll(() =>
      inspect("document.querySelector('.cv-material-reader pre')?.textContent"),
    )
    .toContain("Independent DOCX material");
  await inspect(
    "document.querySelector('.cv-material-reader button[aria-label=\"总结材料\"]').click()",
  );
  await expect
    .poll(() =>
      inspect("document.querySelector('[role=\"dialog\"]')?.textContent"),
    )
    .toContain("请先发送或清空当前草稿");
  assert.equal(requests.length, beforeRemovedSend);
  await inspect(
    "document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))",
  );
  await page.getByRole("button", { name: "独立新问题", exact: true }).click();
  await expect(composer).toHaveValue("");
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  stage = "material-summary-native-start";
  await inspect(
    `document.querySelector('[data-id="standalone:${summaryMaterialId}"] button[aria-label="阅读材料"]').click()`,
  );
  await expect
    .poll(() =>
      inspect("document.querySelector('.cv-material-reader pre')?.textContent"),
    )
    .toContain("Independent DOCX material");
  await inspect(
    "document.querySelector('.cv-material-reader button[aria-label=\"总结材料\"]').click()",
  );
  await expect.poll(nodes).toBe(4);
  await expect(page.locator(".native-detail-shell")).toBeVisible();
  await expect
    .poll(async () =>
      (await snapshot())?.conversation?.messages.some(
        (message) =>
          message.role === "user" && message.text.includes("请总结材料"),
      ),
    )
    .toBe(true);
  const summarySessionId = (await snapshot()).conversation.sessionId;
  await expect
    .poll(async () =>
      (await record(summarySessionId)).value?.messages?.some(
        (message) =>
          message.role === "user" && message.content.includes("请总结材料"),
      ),
    )
    .toBe(true);
  const summaryNative = (await record(summarySessionId)).value;
  assert.equal(summaryNative.delegationSource, undefined);
  assert.equal(summaryNative.scheduledSource, undefined);
  const summaryPrompt = summaryNative.messages
    .filter((message) => message.role === "user")
    .at(-1).content;
  const summaryTurnKey = `${summarySessionId}:${summaryNative.messages.filter((message) => message.role === "user").at(-1).id}`;
  await expect
    .poll(async () =>
      (await snapshot()).view.data.materialSources?.some(
        (source) =>
          source.attachmentId === summaryMaterialId &&
          `${source.sessionId}:${source.messageId}` === summaryTurnKey,
      ),
    )
    .toBe(true);
  await expect
    .poll(() =>
      inspect(
        `document.querySelector(${JSON.stringify(`[data-id="material-source:standalone:${summaryMaterialId}:${summaryTurnKey}"]`)}) !== null`,
      ),
    )
    .toBe(true);
  assert.ok(summaryPrompt.includes("请总结材料"));
  assert.ok(summaryPrompt.includes("Independent DOCX material"));
  await expect
    .poll(() => JSON.stringify(requests.at(-1)).includes("请总结材料"))
    .toBe(true);
  assert.equal(
    (await snapshot()).view.data.canvasId,
    materialCanvasState.view.data.canvasId,
  );
  await expect(
    page.getByRole("region", {
      name: "Keep the selected evidence?",
      exact: true,
    }),
  ).toBeVisible();
  const beforeBusyRequest = requests.length;
  const busyRequestError = await inspect(
    `window.moderaPlugin.requestConversation({workspaceKey:${JSON.stringify(materialCanvasState.view.data.canvasId)},content:'Do not overlap',references:[]}).then(()=>null,error=>String(error))`,
  );
  assert.ok(busyRequestError.includes("等待当前会话"));
  assert.equal(requests.length, beforeBusyRequest);
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect
    .poll(async () => (await record(summarySessionId)).value.run.status)
    .toBe("cancelled");
  await expect
    .poll(() =>
      inspect(
        `document.querySelector(${JSON.stringify(`[data-id="${summaryTurnKey}"] .cv-turn-status`)})?.textContent`,
      ),
    )
    .toContain("已停止");
  const wrongWorkspaceError = await inspect(
    `window.moderaPlugin.requestConversation({workspaceKey:${JSON.stringify(originalCanvas)},content:'Do not change canvas',references:[]}).then(()=>null,error=>String(error))`,
  );
  assert.ok(wrongWorkspaceError.includes("workspace changed"));
  assert.equal(requests.length, beforeBusyRequest);
  stage = "material-selection-native-start";
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await expect
    .poll(() =>
      inspect(
        `document.querySelector(${JSON.stringify(`[data-id="${summaryTurnKey}"] .cv-turn-status`)})?.textContent`,
      ),
    )
    .toContain("已停止");
  await inspect(
    `document.querySelector('[data-id="standalone:${summaryMaterialId}"] button[aria-label="阅读材料"]').click()`,
  );
  await expect
    .poll(() =>
      inspect("document.querySelector('.cv-material-reader pre')?.textContent"),
    )
    .toContain("Independent DOCX material");
  assert.equal(
    await inspect(
      "Array.from(document.querySelectorAll('.cv-turn > h3')).some(node=>node.textContent.includes('[Context:'))",
    ),
    false,
  );
  await inspect(
    "(() => {const element=document.querySelector('.cv-material-reader pre'),range=document.createRange();range.selectNodeContents(element);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);element.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));})()",
  );
  await expect
    .poll(() =>
      inspect(
        "document.querySelector('.cv-material-reader button[aria-label=\"解释选区\"]') !== null",
      ),
    )
    .toBe(true);
  await expect
    .poll(() =>
      inspect(
        "Array.from(document.querySelectorAll('.cv-material-actions button')).every(button=>{const r=button.getBoundingClientRect();return r.left>=0 && r.top>=0 && r.right<=innerWidth && r.bottom<=innerHeight;})",
      ),
    )
    .toBe(true);
  await inspect(
    "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))",
  );
  await capturePaintState("material-reader");
  const materialSelectionImage = await application.evaluate(
    async ({ BrowserWindow, nativeImage }) => {
      for (const window of BrowserWindow.getAllWindows())
        for (const view of window.contentView.children)
          if (
            view.getVisible() &&
            view.webContents?.getURL().startsWith("df-plugin-ui:") &&
            (await view.webContents.executeJavaScript(
              "document.querySelector('.cv-material-actions button[aria-label=\"解释选区\"]') !== null",
            ))
          ) {
            const point = await view.webContents.executeJavaScript(
              "(() => {const r=document.querySelector('.cv-material-actions button[aria-label=\"解释选区\"]').getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()",
            );
            view.webContents.sendInputEvent({ type: "mouseMove", ...point });
            await view.webContents.executeJavaScript(
              "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))",
            );
            await view.webContents.capturePage();
            await new Promise((resolve) => setTimeout(resolve, 250));
            const captured = await view.webContents.capturePage();
            const png = captured.toPNG({ scaleFactor: 1 });
            const decoded = nativeImage.createFromBuffer(png);
            const bitmap = decoded.toBitmap({ scaleFactor: 1 }),
              size = {
                width: png.readUInt32BE(16),
                height: png.readUInt32BE(20),
              };
            if (bitmap.length !== size.width * size.height * 4)
              throw new Error(
                `PNG bitmap dimensions disagree: ${bitmap.length} versus ${size.width}x${size.height}`,
              );
            const regions = await view.webContents.executeJavaScript(
              `(() => ({width:innerWidth,height:innerHeight,regions:['.mu-dialog-heading h2','.cv-material-reader pre','.cv-material-actions button'].map(selector=>{const rect=document.querySelector(selector).getBoundingClientRect();return {selector,x:rect.x,y:rect.y,width:rect.width,height:rect.height};})}))()`,
            );
            const ink = regions.regions.map((region) => {
              let pixels = 0;
              for (
                let y = Math.max(
                  0,
                  Math.ceil((region.y * size.height) / regions.height),
                );
                y <
                Math.min(
                  size.height,
                  Math.floor(
                    ((region.y + region.height) * size.height) / regions.height,
                  ),
                );
                y++
              )
                for (
                  let x = Math.max(
                    0,
                    Math.ceil((region.x * size.width) / regions.width),
                  );
                  x <
                  Math.min(
                    size.width,
                    Math.floor(
                      ((region.x + region.width) * size.width) / regions.width,
                    ),
                  );
                  x++
                ) {
                  const offset = (y * size.width + x) * 4;
                  if (
                    bitmap[offset] < 220 &&
                    bitmap[offset + 1] < 180 &&
                    bitmap[offset + 2] < 180
                  )
                    pixels++;
                }
              return { selector: region.selector, pixels };
            });
            return { png: png.toString("base64"), ink };
          }
    },
  );
  assert.ok(materialSelectionImage);
  await writeFile(
    join(artifacts, "material-selection-reader.png"),
    Buffer.from(materialSelectionImage.png, "base64"),
  );
  await writeFile(
    join(artifacts, "material-reader-ink.json"),
    JSON.stringify(materialSelectionImage.ink, null, 2),
  );
  for (const region of materialSelectionImage.ink)
    assert.ok(
      region.pixels > 20,
      `Reader region did not paint: ${region.selector}`,
    );
  await inspect(
    "document.querySelector('.cv-material-reader button[aria-label=\"解释选区\"]').click()",
  );
  await expect.poll(nodes).toBe(5);
  await expect
    .poll(async () =>
      (await snapshot())?.conversation?.messages.some(
        (message) =>
          message.role === "user" &&
          message.text.includes("请解释以下材料选区"),
      ),
    )
    .toBe(true);
  const selectionSessionId = (await snapshot()).conversation.sessionId;
  await expect
    .poll(async () =>
      (await record(selectionSessionId)).value?.messages?.some(
        (message) =>
          message.role === "user" &&
          message.content.includes("请解释以下材料选区"),
      ),
    )
    .toBe(true);
  const selectedMaterialPrompt = (
    await record(selectionSessionId)
  ).value.messages
    .filter((message) => message.role === "user")
    .at(-1).content;
  assert.ok(selectedMaterialPrompt.includes("请解释以下材料选区"));
  assert.ok(selectedMaterialPrompt.includes("> Independent DOCX material"));
  await expect
    .poll(() => JSON.stringify(requests.at(-1)).includes("请解释以下材料选区"))
    .toBe(true);
  assert.equal(
    (await snapshot()).view.data.canvasId,
    materialCanvasState.view.data.canvasId,
  );
  await expect(
    page.getByRole("region", {
      name: "Keep the selected evidence?",
      exact: true,
    }),
  ).toBeVisible();
  await page.getByText("Keep", { exact: true }).click();
  await page
    .getByRole("button", { name: /提交|确认|Submit|Confirm/ })
    .last()
    .click();
  await expect
    .poll(async () => (await record(selectionSessionId)).value.run.status)
    .toBe("completed");
  await expect
    .poll(
      async () =>
        (await snapshot()).view.data.materialSources?.filter(
          (source) => source.attachmentId === summaryMaterialId,
        ).length,
    )
    .toBe(2);
  stage = "native-startup-receipt";
  await expect(composer).toBeEnabled();
  const receipt = await inspect(
    `window.moderaPlugin.requestConversation({workspaceKey:${JSON.stringify(materialCanvasState.view.data.canvasId)},content:'Verify native startup identity',references:[]})`,
  );
  const received = (await record(receipt.sessionId)).value;
  assert.equal(received.run.runId, receipt.runId);
  assert.equal(received.run.startMessageId, receipt.messageId);
  assert.equal(
    received.messages.find((message) => message.id === receipt.messageId)
      .content,
    "Verify native startup identity",
  );
  assert.equal(received.projectId, materialCanvasState.view.data.projectId);
  await expect.poll(nodes).toBe(6);
  assert.equal(
    (await snapshot()).view.data.canvasId,
    materialCanvasState.view.data.canvasId,
  );
  await expect(
    page.getByRole("region", {
      name: "Keep the selected evidence?",
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect
    .poll(async () => (await record(receipt.sessionId)).value.run.status)
    .toBe("cancelled");
  stage = "material-source-canvas-restore";
  await inspect(
    `window.moderaPlugin.action('canvas.create',JSON.stringify({title:'Source links isolation'}))`,
  );
  await expect
    .poll(async () => (await snapshot())?.view.data.materialSources?.length)
    .toBe(0);
  await inspect(
    `window.moderaPlugin.action('canvas.select',JSON.stringify({canvasId:${JSON.stringify(materialCanvasState.view.data.canvasId)}}))`,
  );
  await expect
    .poll(async () => (await snapshot())?.view.data.canvasId)
    .toBe(materialCanvasState.view.data.canvasId);
  await expect
    .poll(async () => (await snapshot())?.view.data.materialSources?.length)
    .toBe(2);
  await expect
    .poll(() =>
      inspect(
        "document.querySelectorAll('.react-flow__edge[data-id^=\"material-source:\"]').length",
      ),
    )
    .toBe(2);
  await expect
    .poll(() =>
      inspect(
        "Array.from(document.querySelectorAll('.react-flow__edge[data-id^=\"material-source:\"] .react-flow__edge-path')).every(path=>path.getTotalLength()>0)",
      ),
    )
    .toBe(true);
  await inspect(
    "document.querySelector('.react-flow__controls-fitview').click()",
  );
  await new Promise((resolve) => setTimeout(resolve, 250));
  const sourceGraphImage = await application.evaluate(
    async ({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows())
        for (const view of window.contentView.children)
          if (
            view.getVisible() &&
            view.webContents?.getURL().startsWith("df-plugin-ui:") &&
            (await view.webContents.executeJavaScript(
              "document.querySelectorAll('.react-flow__edge[data-id^=\"material-source:\"]').length===2",
            ))
          ) {
            await view.webContents.capturePage();
            await new Promise((resolve) => setTimeout(resolve, 250));
            return (await view.webContents.capturePage())
              .toPNG({ scaleFactor: 1 })
              .toString("base64");
          }
    },
  );
  assert.ok(sourceGraphImage);
  await writeFile(
    join(artifacts, "material-source-canvas.png"),
    Buffer.from(sourceGraphImage, "base64"),
  );
  stage = "automatic-material-summary-queue";
  const beforeAutomatic = requests.length;
  const automaticCanvas = await page.evaluate(
    (projectId) =>
      window.modera.plugins.uiRequest({
        id: "modera.canvas.workbench",
        projectId,
        sessionId: "",
        locale: "zh-CN",
        action: {
          id: "canvas.create",
          value: JSON.stringify({ title: "Automatic materials" }),
        },
      }),
    rootState.view.data.projectId,
  );
  assert.equal(automaticCanvas.data.autoSummarize, true);
  await expect(
    page.locator(".workspace.native-conversation-empty"),
  ).toBeVisible();
  await page.locator(".composer-with-accessory .model-menu-trigger").click();
  await page
    .locator(".composer-with-accessory .model-menu-row")
    .first()
    .click();
  await page
    .locator(".composer-with-accessory .model-options button")
    .filter({ hasText: "canvas-model" })
    .click();
  await expect(
    page.locator(".composer-with-accessory .selected-model"),
  ).toHaveText("canvas-model");
  await page.evaluate(() => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File(["First automatic summary evidence."], "Automatic first.txt", {
        type: "text/plain",
      }),
    );
    transfer.items.add(
      new File(["Second automatic summary evidence."], "Automatic second.txt", {
        type: "text/plain",
      }),
    );
    document
      .querySelector(".workspace.native-workbench")
      .dispatchEvent(
        new DragEvent("drop", {
          dataTransfer: transfer,
          bubbles: true,
          cancelable: true,
        }),
      );
  });
  await expect
    .poll(
      async () => (await snapshot())?.view.data.materials?.[0]?.summary?.state,
    )
    .toBe("started");
  await expect.poll(nodes).toBe(3);
  const firstAutomatic = (await snapshot()).view.data.materials[0].summary;
  assert.equal(
    (await snapshot()).view.data.materials[1].summary.state,
    "queued",
  );
  assert.equal(
    (await snapshot()).view.data.canvasId,
    automaticCanvas.data.canvasId,
  );
  await expect(
    page.getByRole("region", {
      name: "Keep the selected evidence?",
      exact: true,
    }),
  ).toBeVisible();
  const firstAutomaticNative = (await record(firstAutomatic.sessionId)).value;
  assert.equal(
    firstAutomaticNative.run.startMessageId,
    firstAutomatic.messageId,
  );
  assert.equal(firstAutomaticNative.delegationSource, undefined);
  assert.equal(firstAutomaticNative.scheduledSource, undefined);
  assert.ok(
    firstAutomaticNative.messages
      .find((message) => message.id === firstAutomatic.messageId)
      .content.includes("First automatic summary evidence."),
  );
  assert.ok(
    JSON.stringify(requests.at(-1)).includes(
      "First automatic summary evidence.",
    ),
  );
  assert.equal(requests.at(-1).model, "canvas-model");
  await openExecutionSettings();
  await expect(workbenchModel.locator(".model-menu-trigger")).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "恢复默认模型", exact: true }),
  ).toBeDisabled();
  await closeExecutionSettings();
  assert.equal(requests.length, beforeAutomatic + 1);
  await page.getByText("Keep", { exact: true }).click();
  await page
    .getByRole("button", { name: /提交|确认|Submit|Confirm/ })
    .last()
    .click();
  await expect
    .poll(async () => (await record(firstAutomatic.sessionId)).value.run.status)
    .toBe("completed");
  await expect
    .poll(
      async () => (await snapshot())?.view.data.materials?.[1]?.summary?.state,
    )
    .toBe("started");
  await expect.poll(nodes).toBe(4);
  const secondAutomatic = (await snapshot()).view.data.materials[1].summary;
  assert.notEqual(secondAutomatic.sessionId, firstAutomatic.sessionId);
  await expect(
    page.getByRole("region", {
      name: "Keep the selected evidence?",
      exact: true,
    }),
  ).toBeVisible();
  const secondAutomaticNative = (await record(secondAutomatic.sessionId)).value;
  assert.equal(
    secondAutomaticNative.run.startMessageId,
    secondAutomatic.messageId,
  );
  assert.ok(
    secondAutomaticNative.messages
      .find((message) => message.id === secondAutomatic.messageId)
      .content.includes("Second automatic summary evidence."),
  );
  assert.equal(requests.length, beforeAutomatic + 3);
  assert.equal(requests.at(-1).model, "canvas-model");
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect
    .poll(
      async () => (await record(secondAutomatic.sessionId)).value.run.status,
    )
    .toBe("cancelled");
  await expect
    .poll(async () => (await snapshot()).view.data.materialSources?.length)
    .toBe(2);
  stage = "automatic-material-summary-restoration";
  await inspect(
    `window.moderaPlugin.action('canvas.select',JSON.stringify({canvasId:${JSON.stringify(materialCanvasState.view.data.canvasId)}}))`,
  );
  await expect.poll(nodes).toBe(6);
  await inspect(
    `window.moderaPlugin.action('canvas.select',JSON.stringify({canvasId:${JSON.stringify(automaticCanvas.data.canvasId)}}))`,
  );
  await expect.poll(nodes).toBe(4);
  await expect
    .poll(async () => {
      const state = await snapshot();
      return state?.view.data.canvasId === automaticCanvas.data.canvasId
        ? state.view.data.materials.map((material) => material.summary)
        : null;
    })
    .toEqual([firstAutomatic, secondAutomatic]);
  assert.equal(requests.length, beforeAutomatic + 3);
  await expect
    .poll(() =>
      inspect(
        "document.querySelectorAll('.react-flow__edge[data-id^=\"material-source:\"]').length",
      ),
    )
    .toBe(2);
  await inspect(
    "document.querySelector('.react-flow__controls-fitview').click()",
  );
  await new Promise((resolve) => setTimeout(resolve, 250));
  await expect
    .poll(() =>
      inspect(
        "(() => {const rects=Array.from(document.querySelectorAll('.react-flow__node')).map(node=>node.getBoundingClientRect());return rects.length===4 && rects.every((a,i)=>rects.every((b,j)=>i===j || a.right<=b.left || b.right<=a.left || a.bottom<=b.top || b.bottom<=a.top));})()",
      ),
    )
    .toBe(true);
  const automaticImage = await application.evaluate(
    async ({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows())
        for (const view of window.contentView.children)
          if (
            view.getVisible() &&
            view.webContents?.getURL().startsWith("df-plugin-ui:") &&
            (await view.webContents.executeJavaScript(
              "document.querySelectorAll('.cv-material').length===2",
            ))
          ) {
            await view.webContents.capturePage();
            await new Promise((resolve) => setTimeout(resolve, 250));
            return (await view.webContents.capturePage())
              .toPNG({ scaleFactor: 1 })
              .toString("base64");
          }
    },
  );
  assert.ok(automaticImage);
  await writeFile(
    join(artifacts, "automatic-material-canvas.png"),
    Buffer.from(automaticImage, "base64"),
  );
  stage = "automatic-material-summary-failure";
  const beforeAutomaticFailure = requests.length;
  await inspect(
    `(() => {const transfer=new DataTransfer();transfer.items.add(new File(['   '],'Empty automatic.txt',{type:'text/plain'}));transfer.items.add(new File(['Evidence after explicit dismissal.'],'After dismissal.txt',{type:'text/plain'}));document.querySelector('.react-flow__pane').dispatchEvent(new DragEvent('drop',{dataTransfer:transfer,bubbles:true,cancelable:true,clientX:500,clientY:550}));})()`,
  );
  await expect
    .poll(
      async () => (await snapshot())?.view.data.materials?.[2]?.summary?.state,
    )
    .toBe("attention");
  assert.equal(
    (await snapshot()).view.data.materials[3].summary.state,
    "queued",
  );
  assert.equal(requests.length, beforeAutomaticFailure);
  const failedMaterialId = (await snapshot()).view.data.materials[2]
    .attachmentId;
  await inspect(
    `document.querySelector('[data-id="standalone:${failedMaterialId}"] button[aria-label="取消此材料自动摘要"]').click()`,
  );
  await expect
    .poll(
      async () => (await snapshot())?.view.data.materials?.[3]?.summary?.state,
    )
    .toBe("started");
  assert.equal((await snapshot()).view.data.materials[2].summary, undefined);
  await expect(
    page.getByRole("region", {
      name: "Keep the selected evidence?",
      exact: true,
    }),
  ).toBeVisible();
  const afterDismissal = (await snapshot()).view.data.materials[3].summary;
  assert.ok(
    JSON.stringify(requests.at(-1)).includes(
      "Evidence after explicit dismissal.",
    ),
  );
  assert.equal(requests.length, beforeAutomaticFailure + 1);
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect
    .poll(async () => (await record(afterDismissal.sessionId)).value.run.status)
    .toBe("cancelled");
  stage = "material-source-recovery";
  const recoveryAttachmentId = (await snapshot()).view.data.materials[0]
    .attachmentId;
  const requestsBeforeRecovery = requests.length;
  await page.getByRole("button", { name: "主页", exact: true }).click();
  await expect(page.locator(".workspace.native-workbench")).toHaveCount(0);
  const recoveryCanvas = await page.evaluate(
    async ({ projectId, attachmentId }) => {
      const request = {
        id: "modera.canvas.workbench",
        projectId,
        sessionId: "",
        locale: "zh-CN",
      };
      const canvas = await window.modera.plugins.uiRequest({
        ...request,
        action: {
          id: "canvas.create",
          value: JSON.stringify({ title: "Recovery canvas" }),
        },
      });
      const canvasId = canvas.data.canvasId;
      await window.modera.plugins.uiRequest({
        ...request,
        action: {
          id: "materials.add",
          value: JSON.stringify({
            canvasId,
            attachmentIds: [attachmentId],
            x: 0,
            y: 0,
          }),
        },
      });
      await window.modera.plugins.uiRequest({
        ...request,
        action: {
          id: "materials.claim",
          value: JSON.stringify({ canvasId, attachmentId }),
        },
      });
      return canvas;
    },
    {
      projectId: rootState.view.data.projectId,
      attachmentId: recoveryAttachmentId,
    },
  );
  await nav.getByRole("button", { name: "思维画布", exact: true }).click();
  await expect
    .poll(
      async () => (await snapshot())?.view.data.materials?.[0]?.summary?.state,
    )
    .toBe("claimed");
  assert.equal(requests.length, requestsBeforeRecovery);
  const recoveryMaterial = await inspect(
    `window.moderaPlugin.materials.extract(${JSON.stringify(recoveryAttachmentId)})`,
  );
  const recoveryReceipt = await inspect(
    `window.moderaPlugin.requestConversation({workspaceKey:${JSON.stringify(recoveryCanvas.data.canvasId)},content:'Recover material linkage',sourceMaterial:{id:${JSON.stringify(recoveryAttachmentId)},revision:${JSON.stringify(recoveryMaterial.revision)}},references:[{providerId:'modera.canvas.materials',resourceId:${JSON.stringify(JSON.stringify({ canvasId: recoveryCanvas.data.canvasId, attachmentId: recoveryAttachmentId }))},title:'Recovery material'}]})`,
  );
  await expect(
    page.getByRole("region", {
      name: "Keep the selected evidence?",
      exact: true,
    }),
  ).toBeVisible();
  const recoverySource = {
    attachmentId: recoveryAttachmentId,
    sessionId: recoveryReceipt.sessionId,
    messageId: recoveryReceipt.messageId,
    revision: recoveryMaterial.revision,
  };
  const badLink = await inspect(
    `window.moderaPlugin.action('materials.link',JSON.stringify({canvasId:${JSON.stringify(recoveryCanvas.data.canvasId)},...${JSON.stringify(recoverySource)},messageId:'unknown-turn'})).then(()=>null,error=>String(error))`,
  );
  assert.ok(badLink.includes("question unavailable"));
  await inspect(
    `window.moderaPlugin.action('materials.attention',JSON.stringify({canvasId:${JSON.stringify(recoveryCanvas.data.canvasId)},attachmentId:${JSON.stringify(recoveryAttachmentId)},error:'Source link failed after native startup',source:${JSON.stringify(recoverySource)}}))`,
  );
  await expect
    .poll(
      async () => (await snapshot())?.view.data.materials?.[0]?.summary?.state,
    )
    .toBe("attention");
  assert.deepEqual(
    (await snapshot()).view.data.materials[0].summary.source,
    recoverySource,
  );
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await inspect(
    `document.querySelector('[data-id="standalone:${recoveryAttachmentId}"] button[aria-label="阅读材料"]').click()`,
  );
  await expect
    .poll(() =>
      inspect("document.querySelector('.cv-material-reader pre')?.textContent"),
    )
    .toContain("First automatic summary evidence.");
  await expect
    .poll(() =>
      inspect(
        "document.querySelector('button[aria-label=\"恢复来源连线\"]') !== null",
      ),
    )
    .toBe(true);
  const recoveryImage = await application.evaluate(
    async ({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows())
        for (const view of window.contentView.children)
          if (
            view.getVisible() &&
            view.webContents?.getURL().startsWith("df-plugin-ui:") &&
            (await view.webContents.executeJavaScript(
              "document.querySelector('button[aria-label=\"恢复来源连线\"]') !== null",
            ))
          ) {
            await view.webContents.capturePage();
            await new Promise((resolve) => setTimeout(resolve, 250));
            return (await view.webContents.capturePage())
              .toPNG({ scaleFactor: 1 })
              .toString("base64");
          }
    },
  );
  assert.ok(recoveryImage);
  await writeFile(
    join(artifacts, "material-source-recovery.png"),
    Buffer.from(recoveryImage, "base64"),
  );
  await inspect(
    "document.querySelector('button[aria-label=\"恢复来源连线\"]').click()",
  );
  await expect
    .poll(
      async () => (await snapshot())?.view.data.materials?.[0]?.summary?.state,
    )
    .toBe("started");
  assert.deepEqual((await snapshot()).view.data.materialSources, [
    recoverySource,
  ]);
  assert.equal(requests.length, requestsBeforeRecovery + 1);
  await expect.poll(nodes).toBe(2);
  await inspect(
    "document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))",
  );
  await inspect(
    `document.querySelector('[data-id="${recoveryReceipt.sessionId}:${recoveryReceipt.messageId}"] button[aria-label="查看完整会话"]').click()`,
  );
  await expect(page.locator(".native-detail-shell")).toBeVisible();
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect
    .poll(
      async () => (await record(recoveryReceipt.sessionId)).value.run.status,
    )
    .toBe("cancelled");
  await inspect(
    `window.moderaPlugin.action('canvas.select',JSON.stringify({canvasId:${JSON.stringify(automaticCanvas.data.canvasId)}}))`,
  );
  await expect
    .poll(async () => (await snapshot())?.view.data.canvasId)
    .toBe(automaticCanvas.data.canvasId);
  await inspect(
    `window.moderaPlugin.action('canvas.select',JSON.stringify({canvasId:${JSON.stringify(recoveryCanvas.data.canvasId)}}))`,
  );
  await expect
    .poll(async () => (await snapshot())?.view.data.canvasId)
    .toBe(recoveryCanvas.data.canvasId);
  assert.deepEqual((await snapshot()).view.data.materialSources, [
    recoverySource,
  ]);
  assert.equal(requests.length, requestsBeforeRecovery + 1);
  stage = "mount-existing-native-session";
  const requestsBeforeMount = requests.length;
  const nativeSource = await page.evaluate(
    async ({ id, projectId }) => {
      const result = await window.modera.conversations.list(projectId);
      if (!result.ok) throw Error(result.error.message);
      return result.value.find((item) => item.id === id);
    },
    { id: recoveryReceipt.sessionId, projectId: rootState.view.data.projectId },
  );
  assert.ok(nativeSource);
  await inspect(
    "window.moderaPlugin.action('canvas.create',JSON.stringify({title:'Existing conversation mount'}))",
  );
  await expect(page.locator(".native-conversation-empty")).toBeVisible();
  await page.getByRole("button", { name: "添加已有会话", exact: true }).click();
  const picker = page.locator(".native-session-picker");
  await expect(picker).toBeVisible();
  await picker
    .getByRole("textbox", { name: "搜索原生会话" })
    .fill(nativeSource.title.replace(/\s+/g, " "));
  await expect(picker.locator("label")).toHaveCount(1);
  await picker.locator("label").getByRole("checkbox").check();
  await page.getByRole("button", { name: "添加 1", exact: true }).click();
  await expect(picker).toBeHidden();
  await expect.poll(nodes).toBe(1);
  const mounted = (await snapshot()).view.data;
  assert.ok(
    mounted.transcripts.some(
      (transcript) =>
        transcript.sessionId === recoveryReceipt.sessionId &&
        transcript.messages.some(
          (message) =>
            message.id === recoveryReceipt.messageId && message.role === "user",
        ),
    ),
  );
  assert.equal(requests.length, requestsBeforeMount);
  await inspect(
    `document.querySelector('[data-id="${recoveryReceipt.sessionId}:${recoveryReceipt.messageId}"] button[aria-label="查看完整会话"]').click()`,
  );
  await expect(page.locator(".native-detail-shell")).toBeVisible();
  await page.screenshot({ path: join(artifacts, "mounted-native-detail.png") });
  assert.equal(requests.length, requestsBeforeMount);
  stage = "canvas-role-settings";
  await inspect(
    "window.moderaPlugin.action('canvas.create',JSON.stringify({title:'Native role execution'}))",
  );
  await expect(page.locator(".native-conversation-empty")).toBeVisible();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "子智能体配置", exact: true })
    .click();
  const settingsGuest = (code) =>
    application.evaluate(async ({ webContents }, code) => {
      const wc = webContents
        .getAllWebContents()
        .find((wc) => wc.getURL().includes("settings.html"));
      if (!wc) return null;
      return wc.executeJavaScript(code);
    }, code);
  await expect
    .poll(() => settingsGuest("!!window.moderaPlugin?.settings"))
    .toBe(true);
  await settingsGuest(
    `(async () => { const catalog=await window.moderaPlugin.settings.action('catalog'); return window.moderaPlugin.settings.action('saveRole',JSON.stringify({revision:catalog.revision,role:{id:'canvas_reviewer',name:'画布审阅者',description:'验证材料与来源',prompt:'CANVAS_ROLE_POLICY',enabled:true,tools:['attachment_read'],selection:{profileId:${JSON.stringify(fixtureProfile.id)},model:'canvas-model',reasoningEffort:'medium'}}})); })()`,
  );
  await nav.getByRole("button", { name: "思维画布", exact: true }).click();
  await expect(page.locator(".native-conversation-empty")).toBeVisible();
  await page.getByRole("button", { name: "执行设置", exact: true }).click();
  const rolePicker = page.getByRole("combobox", { name: "新独立问题的角色" });
  await expect(
    rolePicker.locator('option[value="canvas_reviewer"]'),
  ).toHaveCount(1);
  await rolePicker.selectOption("canvas_reviewer");
  await page.screenshot({ path: join(artifacts, "canvas-role-settings.png") });
  await closeExecutionSettings();
  await composer.fill("Verify role evidence");
  await composer.evaluate((element) => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File(["ROLE_ATTACHMENT_EVIDENCE"], "Role evidence.txt", {
        type: "text/plain",
      }),
    );
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: transfer,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(
    page.getByRole("button", { name: "移除 Role evidence.txt", exact: true }),
  ).toBeVisible();
  stage = "canvas-role-native-question";
  await composer.press("Enter");
  await expect(
    page.getByRole("region", {
      name: "Keep the selected evidence?",
      exact: true,
    }),
  ).toBeVisible();
  const roleState = await snapshot();
  const roleSessionId = roleState.conversation.sessionId;
  const roleRecord = (await record(roleSessionId)).value;
  assert.equal(roleRecord.delegateExecution.roleName, "画布审阅者");
  assert.equal(roleRecord.delegateExecution.selection.model, "canvas-model");
  assert.equal(roleRecord.messages[0].attachments[0].name, "Role evidence.txt");
  assert.ok(
    JSON.stringify(requests.at(-1).messages).includes("CANVAS_ROLE_POLICY"),
  );
  assert.ok(
    JSON.stringify(requests.at(-1).messages).includes("Role evidence.txt"),
  );
  assert.ok(
    requests
      .at(-1)
      .tools.some((tool) => tool.function.name === "attachment_read"),
  );
  assert.equal(requests.at(-1).model, "canvas-model");
  await page
    .locator(".native-detail-shell")
    .getByText("Keep", { exact: true })
    .click();
  await page
    .locator(".native-detail-shell")
    .getByRole("button", { name: /提交|确认|Submit|Confirm/ })
    .last()
    .click();
  await expect(
    page
      .locator(".native-detail-shell")
      .getByRole("button", { name: "允许", exact: true }),
  ).toBeVisible();
  await page
    .locator(".native-detail-shell")
    .getByRole("button", { name: "允许", exact: true })
    .click();
  await expect
    .poll(async () => (await record(roleSessionId)).value.run.status)
    .toBe("completed");
  assert.ok(
    JSON.stringify(requests.at(-1).messages).includes(
      "ROLE_ATTACHMENT_EVIDENCE",
    ),
  );
  await expect
    .poll(() =>
      inspect("document.querySelector('.cv-turn-actor')?.textContent"),
    )
    .toContain("画布审阅者");
  const roleCanvasImage = await application.evaluate(
    async ({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows())
        for (const view of window.contentView.children) {
          if (
            !view.getVisible() ||
            !view.webContents?.getURL().startsWith("df-plugin-ui:")
          )
            continue;
          if (
            !(await view.webContents.executeJavaScript(
              "document.querySelector('.cv-turn-actor')?.textContent.includes('画布审阅者')",
            ))
          )
            continue;
          await view.webContents.capturePage();
          await new Promise((resolve) => setTimeout(resolve, 250));
          return (await view.webContents.capturePage())
            .toPNG({ scaleFactor: 1 })
            .toString("base64");
        }
    },
  );
  assert.ok(roleCanvasImage);
  await writeFile(
    join(artifacts, "canvas-role-node.png"),
    Buffer.from(roleCanvasImage, "base64"),
  );
  await page.screenshot({
    path: join(artifacts, "canvas-role-native-detail.png"),
  });
  await page.getByRole("button", { name: "执行设置", exact: true }).click();
  await expect(
    page.getByRole("combobox", { name: "新独立问题的角色" }),
  ).toHaveValue("canvas_reviewer");
  await page
    .getByRole("combobox", { name: "新独立问题的角色" })
    .selectOption("");
  await closeExecutionSettings();
  await composer.fill("Follow up with the same role");
  await composer.press("Enter");
  await expect
    .poll(
      async () =>
        (await record(roleSessionId)).value.messages.filter(
          (message) => message.role === "user",
        ).length,
    )
    .toBe(2);
  await expect
    .poll(async () => (await record(roleSessionId)).value.run.status)
    .toBe("completed");
  assert.equal(
    (await record(roleSessionId)).value.delegateExecution.roleName,
    "画布审阅者",
  );
  assert.equal(requests.at(-1).model, "canvas-model");
  assert.ok(
    JSON.stringify(requests.at(-1).messages).includes("CANVAS_ROLE_POLICY"),
  );
  stage = "graph-history-exclusion";
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await inspect(
    "window.moderaPlugin.action('canvas.create', JSON.stringify({title:'Graph history boundary'}))",
  );
  await expect(page.locator(".native-conversation-empty")).toBeVisible();
  await composer.fill("EXCLUDED_GRAPH_HISTORY");
  await composer.press("Enter");
  await expect.poll(nodes).toBe(1);
  const graphSession = (await snapshot()).conversation.sessionId;
  await finishRun(graphSession);
  await composer.fill("SELECTED_GRAPH_QUESTION");
  await composer.press("Enter");
  await expect
    .poll(
      async () =>
        (await record(graphSession)).value.messages
          .filter((message) => message.role === "user")
          .at(-1)?.content,
    )
    .toBe("SELECTED_GRAPH_QUESTION");
  await finishRun(graphSession);
  const graphUsers = (await record(graphSession)).value.messages.filter(
    (message) => message.role === "user",
  );
  const graphCanvas = (await snapshot()).view.data.canvasId;
  await inspect(
    `window.moderaPlugin.action('references.set', JSON.stringify({canvasId:${JSON.stringify(graphCanvas)},references:[{source:${JSON.stringify(`${graphSession}:${graphUsers[0].id}`)},target:${JSON.stringify(`${graphSession}:${graphUsers[1].id}`)},depth:'full',excluded:true}]}))`,
  );
  await expect
    .poll(async () =>
      (await snapshot()).view.conversationView.followupContexts?.some(
        (item) =>
          item.sessionId === graphSession &&
          item.messageId === graphUsers[1].id,
      ),
    )
    .toBe(true);
  for (const question of [
    "First graph-controlled followup",
    "Second graph-controlled followup",
  ]) {
    const before = requests.length;
    await composer.fill(question);
    await composer.press("Enter");
    await expect
      .poll(
        async () =>
          (await record(graphSession)).value.messages
            .filter((message) => message.role === "user")
            .at(-1)?.contextInput,
      )
      .toBe(question);
    await finishRun(graphSession);
    for (const request of requests.slice(before)) {
      assert.equal(
        request.messages.filter((message) => message.role === "user").length,
        1,
      );
      const sent = JSON.stringify(request.messages);
      assert.ok(sent.includes("SELECTED_GRAPH_QUESTION"));
      assert.equal(sent.includes("EXCLUDED_GRAPH_HISTORY"), false);
    }
    const user = (await record(graphSession)).value.messages
      .filter((message) => message.role === "user")
      .at(-1);
    assert.equal(user.contextMode, "compiled");
    assert.equal(user.contextInput, question);
  }
  assert.ok(
    (await record(graphSession)).value.messages.some(
      (message) => message.content === "EXCLUDED_GRAPH_HISTORY",
    ),
  );
  await page.screenshot({
    path: join(artifacts, "graph-context-native-detail.png"),
  });
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      {
        simulatedProvider: true,
        actualHost: true,
        projectId: rootState.view.data.projectId,
        sourceId,
        branchId,
        historicalId: historical.id,
        mountedCanvasId: mounted.canvasId,
        requests,
      },
      null,
      2,
    ),
  );
  console.log(`Project canvas desktop passed: ${artifacts}`);
} catch (error) {
  if (application) {
    const surfaces = await application
      .evaluate(async ({ BrowserWindow }) => {
        const result = [];
        for (const window of BrowserWindow.getAllWindows())
          for (const view of window.contentView.children) {
            if (!view.webContents?.getURL().startsWith("df-plugin-ui:"))
              continue;
            result.push({
              visible: view.getVisible(),
              bounds: view.getBounds(),
              snapshot: await view.webContents
                .executeJavaScript("window.moderaPlugin?.snapshot()")
                .catch((cause) => String(cause)),
              nodes: await view.webContents
                .executeJavaScript(
                  "Array.from(document.querySelectorAll('.react-flow__node')).map(node => ({id:node.dataset.id,text:node.innerText}))",
                )
                .catch((cause) => String(cause)),
              text: await view.webContents
                .executeJavaScript("document.body.innerText")
                .catch((cause) => String(cause)),
            });
          }
        return result;
      })
      .catch((cause) => String(cause));
    await writeFile(
      join(artifacts, "failure-surfaces.json"),
      JSON.stringify(surfaces, null, 2),
    );
  }
  const page = application?.windows()[0];
  if (page) {
    const layout = await page
      .evaluate(() => ({
        viewport: { width: innerWidth, height: innerHeight },
        surfaces: Array.from(
          document.querySelectorAll(".plugin-frontend-surface"),
        ).map((element) => ({
          rect: element.getBoundingClientRect().toJSON(),
          hidden: element.hasAttribute("hidden"),
          ancestors: Array.from(
            (function* () {
              for (
                let parent = element.parentElement;
                parent;
                parent = parent.parentElement
              )
                yield parent;
            })(),
          ).map((parent) => ({
            className: parent.className,
            rect: parent.getBoundingClientRect().toJSON(),
            overflow: getComputedStyle(parent).overflow,
            display: getComputedStyle(parent).display,
          })),
        })),
        overlays: Array.from(
          document.querySelectorAll(
            '[role="dialog"], [role="menu"], [aria-modal="true"]',
          ),
        ).map((element) => ({
          text: element.textContent?.slice(0, 200),
          rect: element.getBoundingClientRect().toJSON(),
        })),
      }))
      .catch((cause) => String(cause));
    await writeFile(
      join(artifacts, "failure-host-layout.json"),
      JSON.stringify(layout, null, 2),
    );
  }
  if (page)
    await page
      .screenshot({ path: join(artifacts, "failure.png"), timeout: 5000 })
      .catch(() => {});
  await writeFile(
    join(artifacts, "failure.json"),
    JSON.stringify({ stage, error: String(error), requests }, null, 2),
  );
  throw error;
} finally {
  clearTimeout(watchdog);
  if (application) {
    let timeout;
    try {
      await Promise.race([
        application.close(),
        new Promise((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error("Shutdown timeout")),
            5000,
          );
        }),
      ]);
    } catch {
      application.process().kill();
    } finally {
      clearTimeout(timeout);
    }
  }
  await new Promise((resolve) => server.close(resolve));
  assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
  await rm(root, { recursive: true, force: true });
}
