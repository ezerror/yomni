import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-queue-"));
const id = randomUUID();
const now = new Date().toISOString();
const message = (content) => ({
  id: randomUUID(),
  role: "user",
  content,
  createdAt: now,
});
const initial = {
  id,
  projectId: "default",
  title: "Queue acceptance fixture",
  createdAt: now,
  updatedAt: now,
  messages: [message("Initial message")],
  pendingInputs: [
    message("First queued"),
    message("Second queued"),
    message("Third queued"),
  ],
};
const path = join(data, "sessions", "conversations", `${id}.json`);
await mkdir(join(data, "sessions", "conversations"), { recursive: true });
await writeFile(path, JSON.stringify(initial));
const clearId = randomUUID();
const clearPath = join(data, "sessions", "conversations", `${clearId}.json`);
const clearFixture = { ...initial, id: clearId, title: "Clear queue fixture" };
await writeFile(clearPath, JSON.stringify(clearFixture));
const moveId = randomUUID();
const movePath = join(data, "sessions", "conversations", `${moveId}.json`);
const moveFixture = { ...initial, id: moveId, title: "Move queue fixture" };
await writeFile(movePath, JSON.stringify(moveFixture));
const queueAction = async (row, name) => {
  await row.locator(".mu-menu-trigger").click();
  return row.page().getByRole("menuitem", { name, exact: true }).last();
};
let app;
async function launch() {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  const page = await app.firstWindow();
  await page.getByText(initial.title, { exact: true }).click();
  await expect(page.locator(".queued-inputs")).toBeVisible();
  return page;
}
try {
  let page = await launch();
  let rows = page.locator(".queued-inputs ol > li");
  await expect(rows).toHaveCount(3);
  await app.evaluate(({ BrowserWindow }, sessionId) => {
    BrowserWindow.getAllWindows()[0].webContents.send("runs:event", {
      type: "run.started",
      sessionId,
      runId: "timing-ui-test",
    });
  }, id);
  await expect(
    page.getByRole("combobox", { name: "排队执行时机", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "调整方向", exact: true }),
  ).toHaveCount(3);
  await page.screenshot({ path: join(data, "queue-layout.png") });
  await page.evaluate(() =>
    localStorage.setItem("modera.theme", JSON.stringify({ mode: "dark" })),
  );
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByText(initial.title, { exact: true }).click();
  await app.evaluate(({ BrowserWindow }, sessionId) => {
    BrowserWindow.getAllWindows()[0].webContents.send("runs:event", {
      type: "run.started",
      sessionId,
      runId: "timing-ui-test",
    });
  }, id);
  await expect(
    page.getByRole("combobox", { name: "排队执行时机", exact: true }),
  ).toHaveCount(0);
  await page.screenshot({ path: join(data, "queue-layout-dark.png") });
  await app.evaluate(({ BrowserWindow }, sessionId) => {
    BrowserWindow.getAllWindows()[0].webContents.send("runs:event", {
      type: "model.text.delta",
      sessionId,
      runId: "timing-ui-test",
      delta: "Final answer is streaming",
    });
  }, id);
  await expect(
    page.locator(".mu-agent-activity-toggle").last(),
  ).toHaveAttribute("aria-expanded", "false");
  await expect(
    page
      .locator(".message-row.assistant")
      .filter({ hasText: "Final answer is streaming" }),
  ).toBeVisible();
  await app.evaluate(({ BrowserWindow }, sessionId) => {
    BrowserWindow.getAllWindows()[0].webContents.send("runs:event", {
      type: "model.message.phase",
      sessionId,
      runId: "timing-ui-test",
      phase: "final_answer",
    });
  }, id);
  await expect(
    page.locator(".mu-agent-activity-toggle").last(),
  ).toHaveAttribute("aria-expanded", "false");
  await expect(
    page.getByRole("button", { name: "执行下一条排队消息", exact: true }),
  ).toHaveCount(0);
  await app.evaluate(({ BrowserWindow }, sessionId) => {
    BrowserWindow.getAllWindows()[0].webContents.send("runs:event", {
      type: "run.cancelled",
      sessionId,
      runId: "timing-ui-test",
    });
  }, id);
  await expect(
    page.getByRole("button", { name: "调整方向", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "执行下一条排队消息", exact: true }),
  ).toBeVisible();
  const retryFailure = await page.evaluate(
    async ({ id, profileId }) => {
      try {
        const result = await window.modera.runs.retryQueued({
          sessionId: id,
          projectId: "default",
          selection: {
            profileId,
            model: "missing-model",
            reasoningEffort: "none",
          },
        });
        return !result.ok;
      } catch {
        return true;
      }
    },
    { id, profileId: randomUUID() },
  );
  expect(retryFailure).toBe(true);
  const failedStart = JSON.parse(await readFile(path, "utf8"));
  expect(failedStart.messages).toEqual(initial.messages);
  expect(failedStart.pendingInputs.map((item) => item.content)).toEqual(
    initial.pendingInputs.map((item) => item.content),
  );
  expect(failedStart.pendingInputs[0].queueFailure.message).toBeTruthy();
  // Editing below also proves failed startup released the head claim.
  await (await queueAction(rows.first(), "编辑排队消息")).click();
  await page
    .getByRole("textbox", { name: "编辑排队消息", exact: true })
    .fill("Edited first");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(rows.first()).toContainText("Edited first");
  await (await queueAction(rows.last(), "上移")).click();
  await expect(rows.nth(1)).toContainText("Third queued");
  await rows.last().getByRole("button", { name: "移除", exact: true }).click();
  await expect(rows).toHaveCount(2);
  const saved = JSON.parse(await readFile(path, "utf8"));
  expect(saved.pendingInputs.map((item) => item.content)).toEqual([
    "Edited first",
    "Third queued",
  ]);
  expect(saved.messages).toEqual(initial.messages);
  // Invalid requests must fail without changing the authoritative queue.
  const rejected = await page.evaluate(
    async ({ id, messageId }) => {
      try {
        await window.modera.conversations.changeQueuedInput(
          id,
          "default",
          messageId,
          { remove: true, content: "invalid combined operation" },
        );
        return false;
      } catch {
        return true;
      }
    },
    { id, messageId: saved.pendingInputs[0].id },
  );
  expect(rejected).toBe(true);
  await app.close();
  app = undefined;
  page = await launch();
  rows = page.locator(".queued-inputs ol > li");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("Edited first");
  await expect(rows.last()).toContainText("Third queued");
  await (await queueAction(rows.first(), "编辑排队消息")).click();
  const editor = page.getByRole("textbox", {
    name: "编辑排队消息",
    exact: true,
  });
  await editor.fill("Keep my unsaved correction");
  // Remove through the real host API while the renderer still has its snapshot.
  await page.evaluate(
    async ({ id, messageId }) => {
      await window.modera.conversations.changeQueuedInput(
        id,
        "default",
        messageId,
        { remove: true },
      );
    },
    { id, messageId: saved.pendingInputs[0].id },
  );
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.locator(".queued-inputs [role=alert]")).toContainText(
    "排队消息已不可用",
  );
  await expect(editor).toHaveValue("Keep my unsaved correction");
  expect(
    JSON.parse(await readFile(path, "utf8")).pendingInputs.map(
      (item) => item.content,
    ),
  ).toEqual(["Third queued"]);
  await page.locator(".composer textarea").fill("Existing draft");
  // A synthetic run notification drives the same refresh used by real runs.
  await app.evaluate(({ BrowserWindow }, sessionId) => {
    BrowserWindow.getAllWindows()[0].webContents.send("runs:event", {
      type: "run.input.queued",
      sessionId,
      runId: "queue-test",
    });
  }, id);
  await expect(page.locator(".queued-input-orphan")).toBeVisible();
  await expect(editor).toHaveValue("Keep my unsaved correction");
  // The final remaining item can disappear without unmounting the editor.
  await page.evaluate(
    async ({ id, messageId }) => {
      await window.modera.conversations.changeQueuedInput(
        id,
        "default",
        messageId,
        { remove: true },
      );
    },
    { id, messageId: saved.pendingInputs[1].id },
  );
  await app.evaluate(({ BrowserWindow }, sessionId) => {
    BrowserWindow.getAllWindows()[0].webContents.send("runs:event", {
      type: "run.input.queued",
      sessionId,
      runId: "queue-test",
    });
  }, id);
  await expect(rows).toHaveCount(0);
  await expect(editor).toHaveValue("Keep my unsaved correction");
  await page
    .locator(".queued-input-orphan")
    .getByRole("button", { name: "放回输入框", exact: true })
    .click();
  await expect(page.locator(".composer textarea")).toHaveValue(
    "Keep my unsaved correction\n\nExisting draft",
  );
  await expect(page.locator(".queued-inputs")).toHaveCount(0);
  await page.getByText(clearFixture.title, { exact: true }).click();
  await expect(page.locator(".queued-inputs ol > li")).toHaveCount(3);
  await page.getByRole("button", { name: "清空剩余队列", exact: true }).click();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  expect(JSON.parse(await readFile(clearPath, "utf8"))).toEqual(clearFixture);
  await page.getByRole("button", { name: "清空剩余队列", exact: true }).click();
  await page.evaluate(
    async ({ id, messageId }) => {
      await window.modera.conversations.changeQueuedInput(
        id,
        "default",
        messageId,
        { move: "up" },
      );
    },
    { id: clearId, messageId: clearFixture.pendingInputs[1].id },
  );
  await page.getByRole("button", { name: "确认清空", exact: true }).click();
  await expect(page.locator(".queued-inputs [role=alert]")).toContainText(
    "队列已变化",
  );
  expect(
    JSON.parse(await readFile(clearPath, "utf8")).pendingInputs,
  ).toHaveLength(3);
  // A stale confirmation refreshes automatically before retrying.
  await expect(page.locator(".queued-inputs ol > li").first()).toContainText(
    "Second queued",
  );
  await page.getByRole("button", { name: "清空剩余队列", exact: true }).click();
  await page.getByRole("button", { name: "确认清空", exact: true }).click();
  await expect(page.locator(".queued-inputs")).toHaveCount(0);
  const cleared = JSON.parse(await readFile(clearPath, "utf8"));
  expect(cleared.pendingInputs).toEqual([]);
  expect(cleared.messages).toEqual(clearFixture.messages);
  await app.close();
  app = undefined;
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  page = await app.firstWindow();
  await page.getByText(clearFixture.title, { exact: true }).click();
  await expect(page.locator(".composer textarea")).toBeVisible();
  await expect(page.locator(".queued-inputs")).toHaveCount(0);
  console.log(
    "PASS: queue edit/reorder/remove, strict IPC validation, disk persistence and restart recovery",
    data,
  );
  await page.getByText(moveFixture.title, { exact: true }).click();
  await expect(
    page.getByRole("button", { name: "全部放回输入框", exact: true }),
  ).toBeVisible();
  await page.locator(".composer textarea").fill("Existing transfer draft");
  await page
    .getByRole("button", { name: "全部放回输入框", exact: true })
    .click();
  const merged =
    "First queued\n\nSecond queued\n\nThird queued\n\nExisting transfer draft";
  await expect(page.locator(".composer textarea")).toHaveValue(merged);
  await expect(page.locator(".queued-inputs")).toHaveCount(0);
  const moved = JSON.parse(await readFile(movePath, "utf8"));
  expect(moved.pendingInputs).toEqual([]);
  expect(moved.messages).toEqual(moveFixture.messages);
  await app.close();
  app = undefined;
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  page = await app.firstWindow();
  await page.getByText(moveFixture.title, { exact: true }).click();
  await expect(page.locator(".composer textarea")).toHaveValue(merged);
  await expect(page.locator(".queued-inputs")).toHaveCount(0);
  console.log("PASS: queue-to-draft merge and restart recovery", data);
} finally {
  await app?.close();
}
