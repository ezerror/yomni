import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "modera-tool-ui-"));
const artifacts = resolve("artifacts/desktop/tools");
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
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const input = JSON.parse(body);
  const result = input.messages.findLast((message) => message.role === "tool");
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  const send = (delta) =>
    response.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
  if (!result) {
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
  await approval.getByRole("button", { name: "允许本次", exact: true }).click();
  await expect(approval).toHaveCount(0);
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
  assert.equal(
    await page.locator(".tool-node").evaluate((element) => element.open),
    false,
  );
  await page.screenshot({ path: join(artifacts, "completed.png") });
  await page.locator(".tool-node > summary").click();
  await expect(page.locator(".tool-node-detail")).toBeVisible();
  assert.deepEqual(errors, []);
  console.log(
    "Tool UI flow passed: inline approval, directory result, paired collapsed node.",
  );
} finally {
  await app?.close();
  await new Promise((done) => server.close(done));
  await rm(data, { recursive: true, force: true });
}
