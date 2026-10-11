import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "modera-trusted-renderer-"));
const plugins = bundledPluginPath("");
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const input = JSON.parse(body);
  const result = input.messages.findLast((message) => message.role === "tool");
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  const send = (delta) =>
    response.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
  if (!result)
    send({
      tool_calls: [
        {
          index: 0,
          id: "call-todo",
          type: "function",
          function: {
            name: "todo_manage",
            arguments: '{"action":"add","content":["检查渲染器"]}',
          },
        },
      ],
    });
  else send({ content: "待办已添加。" });
  response.end("data: [DONE]\n\n");
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      MODERA_PLUGINS_DIR: plugins,
      MODERA_TRUSTED_CORE_PLUGINS_DIR: plugins,
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await app.firstWindow();
  const nativeViewsBefore = await app.evaluate(
    ({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.contentView.children.length,
  );
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.evaluate(
    async (baseUrl) =>
      window.modera.models.saveProfile({
        name: "Test",
        protocol: "openai-chat",
        baseUrl,
        defaultModel: "test",
        models: ["test"],
        apiKey: "test-only",
      }),
    `http://127.0.0.1:${server.address().port}/v1`,
  );
  await page.reload();
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("添加检查渲染器任务");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await page
    .locator(".tool-approval")
    .getByRole("button", { name: "允许本次", exact: true })
    .click();
  await expect(page.getByText("待办已添加。")).toBeVisible({ timeout: 15000 });
  const processToggle = page.locator(".process-toggle").last();
  if ((await processToggle.getAttribute("aria-expanded")) === "false")
    await processToggle.click();
  const groupToggle = page.locator(".process-group-toggle").last();
  if ((await groupToggle.getAttribute("aria-expanded")) === "false")
    await groupToggle.click();
  await expect(
    page.locator(".mu-tool-execution[data-state='done']"),
  ).toHaveCount(1);
  await expect(page.locator(".tool-node")).toHaveCount(0);
  await page.locator(".mu-tool-execution-summary").click();
  await expect(page.locator(".mu-tool-execution-body")).toContainText(
    "检查渲染器",
  );
  await expect(page.locator(".plugin-frontend")).toHaveCount(0);
  const nativeViewsAfter = await app.evaluate(
    ({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.contentView.children.length,
  );
  assert.equal(nativeViewsAfter, nativeViewsBefore);
  const project = await page.evaluate(() => window.modera.projects.list());
  await page.evaluate(
    (id) => window.modera.plugins.setEnabled("modera.todo", id, false),
    project.activeId,
  );
  await expect(page.locator(".mu-tool-execution")).toHaveCount(0);
  await expect(page.locator(".tool-node")).toHaveCount(1);
  assert.deepEqual(errors, []);
  console.log(
    "Trusted plugin React renderer passed: direct host DOM, UI package, no WebContentsView, fallback on disable.",
  );
} finally {
  await app?.close();
  await new Promise((done) => server.close(done));
  await rm(data, { recursive: true, force: true });
}
