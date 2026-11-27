import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "yomni-plugin-ui-"));
const plugins = bundledPluginPath("");
const artifacts = resolve("artifacts/desktop/plugin-ui");
await mkdir(artifacts, { recursive: true });
await writeFile(
  join(data, "plugins.json"),
  JSON.stringify({
    installed: [],
    global: { "yomni.todo": true },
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
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      YOMNI_TEST_DATA: data,
      YOMNI_PLUGINS_DIR: plugins,
      YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.evaluate(
    async (baseUrl) =>
      window.yomni.models.saveProfile({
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
  const projectId = (await page.evaluate(() => window.yomni.projects.list()))
    .activeId;
  const todo = await page.evaluate(
    (id) => window.yomni.plugins.list(id),
    projectId,
  );
  assert.equal(
    todo.plugins.find((plugin) => plugin.manifest.id === "yomni.todo")
      ?.effectiveEnabled,
    true,
    `Todo plugin is not active: ${JSON.stringify(todo)}`,
  );
  const ui = await page.evaluate(
    (id) => window.yomni.plugins.uiList(id),
    projectId,
  );
  assert.ok(
    ui.some((item) => item.id === "yomni.todo.result"),
    `Todo UI contribution missing: ${JSON.stringify(ui)}`,
  );
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("添加写日报任务");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await page.waitForFunction(
    () =>
      document.querySelector(
        ".yomni-agent-tool-approval, .yomni-tool-execution[data-state='done']",
      ),
    null,
    { timeout: 30000 },
  );
  if (await page.locator(".yomni-agent-tool-approval").count())
    await page
      .getByRole("region", { name: "工具执行确认" })
      .getByRole("button", { name: "允许", exact: true })
      .click();
  await expect(page.locator(".yomni-agent-activity-toggle")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await page.locator(".yomni-agent-activity-toggle").click();
  await page.locator(".process-group-toggle").click();
  await expect(
    page.locator(".yomni-tool-execution[data-state='done']"),
  ).toHaveCount(1);
  await page.locator(".yomni-tool-execution-summary").click();
  await expect(page.locator(".yomni-tool-execution-detail")).toContainText(
    "写日报",
  );
  await expect(
    page.getByRole("button", { name: "查看完整待办列表" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "待办列表", exact: true }).click();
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
  const projects = await page.evaluate(() => window.yomni.projects.list());
  await page.evaluate(
    (project) => window.yomni.plugins.setEnabled("yomni.todo", false),
    projects.activeId,
  );
  await expect(page.locator(".plugin-header-button")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "查看完整待办列表" }),
  ).toHaveCount(0);
  const raw = page.locator(".yomni-tool-execution-raw");
  await raw.locator("summary").press("Enter");
  await expect(raw).toContainText("参数");
  assert.deepEqual(errors, []);
  console.log(
    "Plugin UI passed: tool renderer, header slot, shared data, add/cycle/delete, hot disable fallback.",
  );
} finally {
  await app?.close();
  await new Promise((done) => server.close(done));
  await rm(data, { recursive: true, force: true });
}
