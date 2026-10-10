import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "modera-tool-remember-"));
const artifacts = resolve("artifacts/desktop/tool-remember");
await mkdir(artifacts, { recursive: true });
await writeFile(
  join(data, "plugins.json"),
  JSON.stringify({
    installed: [],
    global: { "modera.filesystem": true },
    projects: {},
  }),
);
let observed;
let calls = 0;
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const input = JSON.parse(body);
  const result = input.messages.findLast((message) => message.role === "tool");
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  const send = (delta) =>
    response.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
  if (calls++ % 2 === 0) {
    send({ reasoning_content: "先查看项目目录。" });
    send({ content: "我先查看一下当前目录。" });
    send({
      tool_calls: [
        {
          index: 0,
          id: "call-directory",
          type: "function",
          function: { name: "filesystem_read", arguments: '{"path":"."}' },
        },
      ],
    });
  } else {
    observed = JSON.parse(result.content);
    send({ content: "这个目录是**空的**，里面没有文件或子文件夹。" });
  }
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
        name: "UI test",
        protocol: "openai-chat",
        baseUrl,
        defaultModel: "test-model",
        models: ["test-model"],
        apiKey: "test-only",
      }),
    `http://127.0.0.1:${server.address().port}/v1`,
  );
  await page.reload();
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("这个目录有什么");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const approval = page.locator(".messages .tool-approval");
  await expect(approval).toBeVisible();
  assert.notEqual(
    await approval.evaluate((element) => getComputedStyle(element).position),
    "fixed",
  );
  await expect(page.locator(".tool-node")).toHaveCount(1);
  await page.screenshot({ path: join(artifacts, "approval.png") });
  await expect(approval).toContainText("当前项目");
  await approval
    .getByRole("button", { name: "同意且不再询问", exact: true })
    .click();
  await expect(approval).toHaveCount(0);
  await expect(page.locator(".process-toggle")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(page.locator(".tool-node-detail")).toHaveCount(0);
  await page.locator(".process-toggle").click();
  await expect(page.locator(".tool-node.done")).toHaveCount(1);
  await expect(page.locator(".message-content").last()).toContainText(
    "里面没有文件或子文件夹",
  );
  assert.deepEqual(observed, {
    type: "directory",
    path: ".",
    entries: [],
    empty: true,
    hasMore: false,
  });
  const grants = await page.evaluate(() =>
    window.modera.approvals.remembered(),
  );
  assert.equal(grants.length, 1);
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("再看一次");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(() => calls).toBe(4);
  await expect(approval).toHaveCount(0);
  await page.evaluate(
    (id) => window.modera.approvals.revoke(id),
    grants[0].id,
  );
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("撤销后再看一次");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(approval).toBeVisible();
  await approval.getByRole("button", { name: "允许本次", exact: true }).click();
  await expect.poll(() => calls).toBe(6);
  assert.deepEqual(
    await page.evaluate(() => window.modera.approvals.remembered()),
    [],
  );
  assert.deepEqual(errors, []);
  console.log(
    "Remembered approval passed: separate button, repeat execution, revoke and re-prompt.",
  );
} finally {
  await app?.close();
  await new Promise((done) => server.close(done));
  await rm(data, { recursive: true, force: true });
}
