import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "modera-plugin-ui-"));
const artifacts = resolve("artifacts/desktop/plugin-ui");
await mkdir(artifacts, { recursive: true });
await writeFile(
  join(data, "plugins.json"),
  JSON.stringify({
    installed: [],
    global: { "modera.todo": true },
    projects: {},
  }),
);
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
            arguments:
              '{"action":"add","content":["写日报","整理项目文件","检查测试结果"]}',
          },
        },
      ],
    });
  else send({ content: "已添加任务，可以在标题栏查看和调整。" });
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
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await app.firstWindow();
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
    .fill("添加写日报任务");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await page
    .locator(".tool-approval")
    .getByRole("button", { name: "允许本次", exact: true })
    .click();
  await expect(page.locator(".tool-node.done")).toHaveCount(1);
  await page.locator(".tool-node > summary").click();
  await expect(page.locator(".plugin-tool-result")).toContainText("添加待办");
  await page.getByRole("button", { name: "在标题栏查看完整列表" }).click();
  const panel = page.getByRole("dialog", { name: "待办列表" });
  await expect(panel).toContainText("写日报");
  await panel.getByRole("textbox", { name: "添加待办…" }).fill("周末出游");
  await panel.getByRole("button", { name: "添加", exact: true }).click();
  await expect(panel).toContainText("周末出游");
  await panel
    .getByRole("button", { name: "待完成", exact: true })
    .first()
    .click();
  await expect(
    panel.getByRole("button", { name: "进行中", exact: true }),
  ).toHaveCount(1);
  await panel.getByRole("button", { name: "进行中", exact: true }).click();
  await expect(panel).toContainText("1/4 已完成");
  await page.screenshot({ path: join(artifacts, "todo.png") });
  await panel.getByRole("button", { name: "删除", exact: true }).last().click();
  await expect(panel).not.toContainText("周末出游");
  const projects = await page.evaluate(() => window.modera.projects.list());
  await page.evaluate(
    (project) =>
      window.modera.plugins.setEnabled("modera.todo", project, false),
    projects.activeId,
  );
  await expect(page.locator(".plugin-header-button")).toHaveCount(0);
  await expect(page.locator(".plugin-tool-result")).toHaveCount(0);
  await expect(page.locator(".tool-node-detail")).toContainText("调用参数");
  assert.deepEqual(errors, []);
  console.log(
    "Plugin UI passed: tool renderer, header slot, shared data, add/cycle/delete, hot disable fallback.",
  );
} finally {
  await app?.close();
  await new Promise((done) => server.close(done));
  await rm(data, { recursive: true, force: true });
}
