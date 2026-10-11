import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, writeFile, readFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-queue-interrupt-"));
const config = join(data, "overlay.yml");
await writeFile(
  config,
  "version: 1\nprofiles:\n  default:\n    services:\n      host:\n        agent: { provider: modera.default-agent, service: modera.default-agent.runtime }\n",
);
const requests = [];
const answer = "**Replacement finished**\n\n```js\nconst result = 2;\n```";
const menuAction = async (row, name) => {
  const menu = row.locator(".message-actions-more");
  if (!(await menu.evaluate((element) => element.open)))
    await menu.locator("summary").click();
  return row
    .page()
    .locator(".message-actions-menu")
    .getByRole("button", { name, exact: true });
};
const server = createServer(async (request, response) => {
  if (request.url !== "/v1/chat/completions") {
    response.writeHead(404).end();
    return;
  }
  let body = "";
  for await (const chunk of request) body += chunk;
  requests.push(JSON.parse(body));
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.write(
    `data: ${JSON.stringify({ choices: [{ delta: { content: requests.length === 1 ? "First task still running" : answer } }] })}\n\n`,
  );
  if (requests.length > 1 && requests.length !== 5)
    response.end("data: [DONE]\n\n");
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_CONFIG: config,
      MODERA_TEST_DATA: data,
      ELECTRON_RENDERER_URL: "",
    },
  });
  let page = await app.firstWindow();
  await expect(page.locator(".composer textarea")).toBeVisible();
  await app.evaluate(({ dialog }, plugin) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [plugin],
    });
    dialog.showMessageBox = async () => ({
      response: 1,
      checkboxChecked: false,
    });
  }, bundledPluginPath("default-agent"));
  await page.evaluate(async (baseUrl) => {
    await window.modera.plugins.importDirectory();
    const ticket = await window.modera.plugins.prepareEnable(
      "modera.default-agent",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "modera.default-agent",
      null,
      true,
      ticket.value.token,
    );
    await window.modera.models.saveProfile({
      name: "Queue fixture",
      protocol: "openai-chat",
      baseUrl,
      defaultModel: "fixture",
      models: ["fixture"],
    });
  }, `http://127.0.0.1:${server.address().port}/v1`);
  await page.reload();
  const input = page.locator(".composer textarea");
  await expect(
    page.getByRole("button", { name: "发送", exact: true }),
  ).toBeDisabled();
  await input.fill("Start the first task");
  await input.evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(
      new File(["Independent branch attachment"], "branch-notes.txt", {
        type: "text/plain",
      }),
    );
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData,
      }),
    );
  });
  await expect(page.locator(".composer .attachment-chip")).toContainText(
    "branch-notes.txt",
  );
  await expect(
    page.getByRole("button", { name: "发送", exact: true }),
  ).toBeEnabled();
  await input.press("Enter");
  await expect.poll(() => requests.length).toBe(1);
  await expect(
    page.getByRole("combobox", { name: "排队执行时机", exact: true }),
  ).toHaveCount(0);
  await input.fill("Use this correction instead");
  await input.press("Enter");
  await expect(page.locator(".queued-inputs")).toContainText(
    "Use this correction instead",
  );
  await page.locator(".queued-inputs .mu-menu-trigger").click();
  await page
    .getByRole("menuitem", { name: "中断并执行此条", exact: true })
    .click();
  await expect.poll(() => requests.length).toBe(2);
  await expect(
    page.getByText("Replacement finished", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".queued-inputs")).toHaveCount(0);
  const saved = await page.evaluate(async () => {
    const sessions = await window.modera.conversations
      .list("default")
      .then((result) => result.value);
    return window.modera.conversations
      .get(sessions[0].id)
      .then((result) => result.value);
  });
  expect(
    saved.messages.filter(
      (message) => message.content === "Use this correction instead",
    ),
  ).toHaveLength(1);
  expect(saved.run.status).toBe("completed");
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => {
          globalThis.__copiedMessage = text;
        },
      },
    });
  });
  const resultMessage = page
    .locator(".message-row.assistant")
    .filter({ hasText: "Replacement finished" });
  const messageLayout = await resultMessage.evaluate((row) => {
    const content = row
      .querySelector(".message-content")
      .getBoundingClientRect();
    const actions = row
      .querySelector(".message-actions")
      .getBoundingClientRect();
    const buttons = [...row.querySelectorAll(".message-actions > button")].map(
      (button) => ({
        width: button.getBoundingClientRect().width,
        scrollWidth: button.scrollWidth,
      }),
    );
    return { contentBottom: content.bottom, actionsTop: actions.top, buttons };
  });
  expect(messageLayout.actionsTop).toBeGreaterThanOrEqual(
    messageLayout.contentBottom,
  );
  expect(
    messageLayout.buttons.every(
      (button) => button.width >= button.scrollWidth - 1,
    ),
  ).toBe(true);
  await resultMessage.locator(".message-content").click();
  expect(
    await resultMessage.evaluate((row) => getComputedStyle(row).outlineStyle),
  ).toBe("none");
  await expect(page.locator(".message-bookmarks")).toHaveCount(0);
  await page.screenshot({ path: join(data, "chat-layout.png") });
  await expect(await menuAction(resultMessage, "收藏消息")).toBeVisible();
  await page.screenshot({ path: join(data, "chat-actions-open.png") });
  await (await menuAction(resultMessage, "收藏消息")).click();
  await expect(await menuAction(resultMessage, "取消收藏")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const bookmarked = await page.evaluate(
    (id) => window.modera.conversations.get(id).then((result) => result.value),
    saved.id,
  );
  expect(bookmarked.bookmarkedMessageIds).toEqual([
    saved.messages.find((message) => message.content === answer).id,
  ]);
  expect(bookmarked.messages).toEqual(saved.messages);
  await page.reload();
  await page
    .getByRole("button", { name: "Start the first task", exact: true })
    .click();
  await expect(await menuAction(resultMessage, "取消收藏")).toBeVisible();
  const bookmarkList = page.locator(".message-bookmarks");
  await expect(bookmarkList.locator("summary")).toHaveText("消息书签 (1)");
  await bookmarkList.locator("summary").click();
  await bookmarkList.getByRole("button").focus();
  await bookmarkList.getByRole("button").press("Enter");
  await expect(resultMessage).toBeFocused();
  await (await menuAction(resultMessage, "取消收藏")).click();
  await expect(await menuAction(resultMessage, "收藏消息")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(bookmarkList).toHaveCount(0);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => {
          globalThis.__copiedMessage = text;
        },
      },
    });
  });
  const exportedMessage = join(data, "exported-message.md");
  await app.evaluate(({ BrowserWindow }, path) => {
    BrowserWindow.getAllWindows()[0].webContents.session.once(
      "will-download",
      (_event, item) => item.setSavePath(path),
    );
  }, exportedMessage);
  await (await menuAction(resultMessage, "导出 Markdown")).click();
  await expect
    .poll(async () => readFile(exportedMessage, "utf8").catch(() => ""))
    .toBe(answer);
  await resultMessage
    .getByRole("button", { name: "复制 Markdown", exact: true })
    .click();
  expect(await page.evaluate(() => globalThis.__copiedMessage)).toBe(answer);
  await (await menuAction(resultMessage, "复制纯文本")).click();
  const plain = await page.evaluate(() => globalThis.__copiedMessage);
  expect(plain).toContain("Replacement finished");
  expect(plain).toContain("const result = 2;");
  expect(plain).not.toMatch(/\*\*|```|复制|^js$/m);
  await input.fill("My follow-up");
  await (await menuAction(resultMessage, "引用")).click();
  await expect(input).toHaveValue(
    answer
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n") + "\n\nMy follow-up",
  );
  await expect(input).toBeFocused();
  await input.fill("Existing editable draft");
  await (await menuAction(resultMessage, "放回输入框")).click();
  await expect(input).toHaveValue(answer + "\n\nExisting editable draft");
  await expect(input).toBeFocused();
  expect(
    requests[1].messages.some(
      (message) => message.content === "Use this correction instead",
    ),
  ).toBe(true);
  await (await menuAction(resultMessage, "从此处分支")).click();
  await expect
    .poll(() =>
      page.evaluate(
        async () =>
          (
            await window.modera.conversations
              .list("default")
              .then((result) => result.value)
          ).length,
      ),
    )
    .toBe(2);
  await expect(input).toHaveValue("");
  const branch = await page.evaluate(async (sourceId) => {
    const list = await window.modera.conversations
      .list("default")
      .then((result) => result.value);
    return window.modera.conversations
      .get(list.find((item) => item.id !== sourceId).id)
      .then((result) => result.value);
  }, saved.id);
  expect(branch.branchedFrom.sessionId).toBe(saved.id);
  expect(branch.messages.map((message) => message.content)).toEqual(
    saved.messages.map((message) => message.content),
  );
  expect(branch.run).toBeUndefined();
  const source = await page.evaluate(
    (id) => window.modera.conversations.get(id).then((result) => result.value),
    saved.id,
  );
  expect(source.messages).toEqual(saved.messages);
  expect(
    await page.evaluate(
      (id) =>
        JSON.parse(
          localStorage.getItem(`modera.composer.draft.v1:default:${id}`),
        ).input,
      saved.id,
    ),
  ).toBe(answer + "\n\nExisting editable draft");
  await page.getByRole("button", { name: "查看分支来源", exact: true }).click();
  await expect(page.locator("[data-source-target]")).toBeVisible();
  await expect(input).toHaveValue(answer + "\n\nExisting editable draft");
  console.log(
    "PASS: real desktop send, queue, interrupt button, replacement completion and persisted message identity",
    data,
  );
  const originalFile = saved.messages.flatMap(
    (message) => message.attachments ?? [],
  )[0];
  const copiedFile = branch.messages.flatMap(
    (message) => message.attachments ?? [],
  )[0];
  expect(originalFile.id).not.toBe(copiedFile.id);
  await page.evaluate(
    async ({ branchId, sourceId }) => {
      const renamed = await window.modera.conversations.update(branchId, {
        title: "Independent branch",
      });
      if (!renamed.ok) throw new Error(renamed.error.message);
      await window.modera.conversations.delete(sourceId);
    },
    { branchId: branch.id, sourceId: saved.id },
  );
  await expect
    .poll(async () => {
      try {
        await access(join(data, "attachments", originalFile.id, "data"));
        return true;
      } catch {
        return false;
      }
    })
    .toBe(false);
  expect(
    await readFile(join(data, "attachments", copiedFile.id, "data"), "utf8"),
  ).toBe("Independent branch attachment");
  await page.reload();
  await page.getByText("Independent branch", { exact: true }).click();
  await page.getByRole("button", { name: "查看分支来源", exact: true }).click();
  await expect(page.getByText(/来源对话或消息已不可用/)).toBeVisible();
  expect(
    await page.evaluate(
      (id) =>
        window.modera.conversations.get(id).then((result) => result.value),
      branch.id,
    ),
  ).not.toBeNull();
  console.log(
    "PASS: source deletion preserves branch attachment and unavailable-source feedback",
    data,
  );
  await page
    .locator(".message-row.user")
    .first()
    .getByRole("button", { name: "编辑并重发" })
    .click();
  await page.screenshot({ path: join(data, "message-inline-edit.png") });
  await page
    .getByRole("textbox", { name: "编辑并重发", exact: true })
    .fill("Edited first question");
  await page
    .locator(".message-inline-edit")
    .getByRole("button", { name: "发送", exact: true })
    .click();
  await expect.poll(() => requests.length).toBe(3);
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const result = await window.modera.runs.list();
        return result.ok
          ? result.value.filter((run) => run.status === "completed").length
          : -1;
      }),
    )
    .toBe(1);
  expect(JSON.stringify(requests[2].messages)).toContain(
    "Edited first question",
  );
  expect(JSON.stringify(requests[2].messages)).not.toContain(
    "Use this correction instead",
  );
  expect(JSON.stringify(requests[2].messages)).not.toContain(
    "Replacement finished",
  );
  const editedBranch = await page.evaluate(async (parentId) => {
    const sessions = await window.modera.conversations
      .list("default")
      .then((result) => result.value);
    const values = await Promise.all(
      sessions.map((item) =>
        window.modera.conversations.get(item.id).then((result) => result.value),
      ),
    );
    return values.find((item) => item.branchedFrom?.sessionId === parentId);
  }, branch.id);
  expect(
    editedBranch.messages
      .filter((message) => message.role === "user")
      .map((message) => message.content),
  ).toEqual(["Edited first question"]);
  expect(
    (
      await page.evaluate(
        (id) =>
          window.modera.conversations.get(id).then((result) => result.value),
        branch.id,
      )
    ).messages,
  ).toEqual(branch.messages);
  console.log(
    "PASS: edit-and-resend branches without old answers or later user turns",
    data,
  );
  await (
    await menuAction(
      page.locator(".message-row.assistant").last(),
      "在新分支重新生成",
    )
  ).click();
  await expect.poll(() => requests.length).toBe(4);
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const result = await window.modera.runs.list();
        return result.ok
          ? result.value.filter((run) => run.status === "completed").length
          : -1;
      }),
    )
    .toBe(2);
  expect(JSON.stringify(requests[3].messages)).toContain(
    "Edited first question",
  );
  expect(JSON.stringify(requests[3].messages)).not.toContain(
    "Replacement finished",
  );
  expect(
    (
      await page.evaluate(
        (id) =>
          window.modera.conversations.get(id).then((result) => result.value),
        editedBranch.id,
      )
    ).messages,
  ).toEqual(editedBranch.messages);
  console.log(
    "PASS: regenerate reuses the original question in an independent branch",
    data,
  );
  const regenerated = await page.evaluate(async (sourceId) => {
    const sessions = await window.modera.conversations
      .list("default")
      .then((result) => result.value);
    const values = await Promise.all(
      sessions.map((item) =>
        window.modera.conversations.get(item.id).then((result) => result.value),
      ),
    );
    return values.find((item) => item.branchedFrom?.sessionId === sourceId);
  }, editedBranch.id);
  const deleteRow = page.locator(".message-row.assistant");
  const deleteButton = await menuAction(deleteRow, "删除所在轮次");
  await (await menuAction(deleteRow, "删除所在轮次")).click();
  const confirmation = page.getByRole("group", {
    name: "确认删除轮次",
    exact: true,
  });
  await expect(confirmation).toContainText("2 条消息");
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  expect(
    (
      await page.evaluate(
        (id) =>
          window.modera.conversations.get(id).then((result) => result.value),
        regenerated.id,
      )
    ).messages,
  ).toEqual(regenerated.messages);
  await deleteButton.click();
  await confirmation
    .getByRole("button", { name: "确认删除这些消息", exact: true })
    .click();
  await expect(page.locator(".message-row")).toHaveCount(0);
  expect(
    (
      await page.evaluate(
        (id) =>
          window.modera.conversations.get(id).then((result) => result.value),
        regenerated.id,
      )
    ).messages,
  ).toEqual([]);
  expect(
    (
      await page.evaluate(
        (id) =>
          window.modera.conversations.get(id).then((result) => result.value),
        editedBranch.id,
      )
    ).messages,
  ).toEqual(editedBranch.messages);
  console.log(
    "PASS: delete-turn confirmation, cancellation and independent history removal",
    data,
  );
  await input.fill("Cancel this run then delete");
  await input.press("Enter");
  await expect.poll(() => requests.length).toBe(5);
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect
    .poll(
      async () =>
        (
          await page.evaluate(
            (id) =>
              window.modera.conversations
                .get(id)
                .then((result) => result.value),
            regenerated.id,
          )
        ).run?.status,
    )
    .toBe("cancelled");
  await (
    await menuAction(page.locator(".message-row.user"), "删除所在轮次")
  ).click();
  await page
    .getByRole("group", { name: "确认删除轮次", exact: true })
    .getByRole("button", { name: "确认删除这些消息", exact: true })
    .click();
  await expect(page.locator(".message-row")).toHaveCount(0);
  expect(
    (
      await page.evaluate(
        (id) =>
          window.modera.conversations.get(id).then((result) => result.value),
        regenerated.id,
      )
    ).messages,
  ).toEqual([]);
  console.log(
    "PASS: cancellation settles before deleting the cancelled turn",
    data,
  );
} catch (error) {
  console.error(
    "Queue interrupt fixture",
    data,
    await (await app?.firstWindow())?.locator("body").innerText(),
  );
  throw error;
} finally {
  await app?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
