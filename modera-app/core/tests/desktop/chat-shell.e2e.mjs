import { _electron as electron, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "modera-chat-shell-"));
const artifacts = resolve("artifacts/desktop", "chat-shell-" + Date.now());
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
await mkdir(join(data, "sessions", "conversations"), { recursive: true });
await writeFile(join(data, "sessions", "index.json"), JSON.stringify([record]));
await writeFile(
  join(data, "sessions", "conversations", id + ".json"),
  JSON.stringify(record),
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
  await page.evaluate(async () => {
    localStorage.setItem("modera.locale", "zh-CN");
    await window.modera.models.saveProfile({
      name: "Chat shell fixture",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:1/v1",
      defaultModel: "fixture",
      models: ["fixture"],
    });
  });
  await page.reload();
  const chooseOriginal = async () => {
    await page
      .locator(".conversation-row")
      .filter({
        has: page.locator(".conversation-row-title", {
          hasText: /^消息操作回归$/,
        }),
      })
      .first()
      .locator(".conversation")
      .click();
    await expect(page.locator(".topbar")).toContainText("消息操作回归");
  };
  await chooseOriginal();
  await expect(page.locator(".desktop-appearance")).toHaveAttribute(
    "data-layout",
    "connected",
  );
  await expect(page.locator(".activity-bar")).toHaveCSS("flex-basis", "48px");
  assert.equal((await page.locator(".activity-bar").boundingBox()).width, 48);
  await expect(page.locator(".mu-chat-app-sidebar")).toHaveCSS(
    "border-radius",
    "0px",
  );
  await expect(page.locator(".mu-chat-app-main")).toHaveCSS(
    "border-radius",
    "0px",
  );
  const panelGap = await page.evaluate(
    () =>
      document.querySelector(".mu-chat-app-main").getBoundingClientRect().left -
      document.querySelector(".mu-chat-app-sidebar").getBoundingClientRect()
        .right,
  );
  assert.ok(Math.abs(panelGap) <= 1, "connected panels have no visual gap");

  await expect(page.locator(".conversation-project-icon")).toHaveAttribute(
    "aria-label",
    "测试项目",
  );
  await expect(page.locator(".activity-bar button").first()).toHaveCSS(
    "width",
    "32px",
  );
  await expect(page.locator(".message-row.user")).toHaveCount(2);
  await expect(
    page
      .locator(".message-row.user")
      .first()
      .getByRole("button", { name: "编辑消息", exact: true }),
  ).toHaveCount(0);
  await expect(
    page
      .locator(".message-row.user")
      .last()
      .getByRole("button", { name: "编辑消息", exact: true }),
  ).toHaveCount(1);
  await expect(page.locator(".message-actions-more")).toHaveCount(0);
  await expect(
    page
      .locator(".message-row.assistant")
      .last()
      .locator(".message-actions button"),
  ).toHaveCount(3);
  await expect(
    page.locator(".message-row.user .message-content").first(),
  ).toHaveCSS("border-top-width", "0px");
  assert.notEqual(
    await page
      .locator(".messages")
      .evaluate((node) => getComputedStyle(node).maskImage),
    "none",
  );

  const bell = page.locator(".app-sidebar .notification-entry");
  await bell.hover();
  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]
          .contentView.children.map((view) => view.getBounds())
          .some(
            (bounds) =>
              bounds.width <= 400 &&
              bounds.width > 200 &&
              bounds.y < 160 &&
              bounds.height > 100,
          ),
      ),
    )
    .toBe(true);
  await page.locator(".topbar").hover();
  await page.screenshot({ path: join(artifacts, "chat-connected.png") });

  await page
    .locator(".message-row.assistant")
    .last()
    .getByRole("button", { name: "分支到新聊天", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.modera.conversations.list("default")))
          .value.length,
    )
    .toBe(2);

  await page.evaluate(async (originalId) => {
    const listed = await window.modera.conversations.list("default");
    if (!listed.ok) throw new Error(listed.error.message);
    const branch = listed.value.find((entry) => entry.id !== originalId);
    if (!branch) throw new Error("Missing branch");
    await window.modera.conversations.update(branch.id, {
      title: "单独的分支",
    });
    window.dispatchEvent(new Event("modera:conversations-changed"));
  }, id);
  await expect(
    page
      .locator(".conversation-row-title")
      .filter({ hasText: /^单独的分支$/ })
      .first(),
  ).toBeVisible();
  await chooseOriginal();
  await app.evaluate(({ ipcMain }) => {
    globalThis.__shellStarts = [];
    ipcMain.removeHandler("runs:start");
    ipcMain.handle("runs:start", (_event, input) => {
      globalThis.__shellStarts.push(input);
      return { ok: true, value: { runId: "shell-stub-run" } };
    });
  });
  await page
    .locator(".message-row.user")
    .last()
    .getByRole("button", { name: "编辑消息", exact: true })
    .click();
  await page
    .locator(".message-inline-edit textarea")
    .fill("修改后在当前会话重新发送");
  await page.locator(".message-inline-edit-send").click();
  await expect
    .poll(() => app.evaluate(() => globalThis.__shellStarts.length))
    .toBe(1);
  const edit = await app.evaluate(() => globalThis.__shellStarts[0]);
  assert.equal(edit.sessionId, id);
  assert.equal(edit.projectId, "default");
  assert.equal(edit.content, "修改后在当前会话重新发送");
  const saved = (
    await page.evaluate((id) => window.modera.conversations.get(id), id)
  ).value;
  assert.deepEqual(
    saved.messages.map((item) => item.id),
    ["u1", "a1"],
  );
  assert.equal(
    (await page.evaluate(() => window.modera.conversations.list("default")))
      .value.length,
    2,
  );

  await app.evaluate(({ BrowserWindow }, sessionId) => {
    BrowserWindow.getAllWindows()[0].webContents.send("runs:event", {
      type: "run.completed",
      sessionId,
      runId: "shell-stub-run",
      eventSequence: 1,
    });
  }, id);
  await page
    .locator(".message-row.assistant")
    .last()
    .getByRole("button", { name: "重新生成", exact: true })
    .click();
  await expect
    .poll(() => app.evaluate(() => globalThis.__shellStarts.length))
    .toBe(2);
  const retry = await app.evaluate(() => globalThis.__shellStarts[1]);
  assert.equal(retry.sessionId, id);
  assert.equal(retry.content, "第一轮问题");
  assert.equal(
    (await page.evaluate(() => window.modera.conversations.list("default")))
      .value.length,
    2,
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS: connected layout, compact messages/rail, project title, top fade, anchored notification, last-turn edit and regenerate keep the session, explicit branching creates a chat.",
  );
} catch (error) {
  await page?.screenshot({ path: join(artifacts, "failure.png") });
  throw error;
} finally {
  await app?.close();
  console.log("Chat shell evidence:", artifacts);
}
