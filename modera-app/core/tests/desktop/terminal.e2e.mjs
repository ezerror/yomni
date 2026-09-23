import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "modera-terminal-ui-"));
const artifacts = resolve("artifacts/desktop/terminal");
await mkdir(artifacts, { recursive: true });
await writeFile(
  join(data, "plugins.json"),
  JSON.stringify({
    installed: [],
    global: { "modera.terminal": true },
    projects: {},
  }),
);
let requests = 0;
let result;
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const input = JSON.parse(body);
  const last = input.messages.findLast((message) => message.role === "tool");
  if (last) result = JSON.parse(last.content);
  const delta =
    requests++ === 0
      ? {
          tool_calls: [
            {
              index: 0,
              id: "terminal-1",
              type: "function",
              function: {
                name: "terminal_execute",
                arguments: JSON.stringify({
                  command: "echo terminal-ready",
                  description: "测试终端输出",
                }),
              },
            },
          ],
        }
      : { content: "终端测试完成。" };
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.end(
    `data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`,
  );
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
    (baseUrl) =>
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
    .fill("测试终端");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(
    page.locator(".tool-approval .plugin-console-command"),
  ).toContainText("echo terminal-ready");
  await expect(page.locator(".tool-approval")).toContainText("不是安全沙箱");
  assert.equal(result, undefined);
  await page.screenshot({ path: join(artifacts, "approval.png") });
  await page
    .locator(".tool-approval")
    .getByRole("button", { name: "允许本次", exact: true })
    .click();
  await expect(page.locator(".tool-node.done")).toHaveCount(1);
  await page.locator(".tool-node.done > summary").click();
  await expect(page.locator(".plugin-tool-result")).toContainText("退出码 0");
  await expect(page.locator(".plugin-tool-result")).toContainText(
    "terminal-ready",
  );
  await expect.poll(() => requests).toBe(2);
  assert.equal(result.exitCode, 0);
  await expect(
    page.getByRole("button", { name: "交互终端", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "终端日志", exact: true }),
  ).toHaveCount(0);
  assert.deepEqual(errors, []);
  await page.screenshot({ path: join(artifacts, "result.png") });
  console.log(
    "Terminal desktop passed: plugin approval, one call, actual shell output and result renderer.",
  );
} finally {
  await app?.close();
  await new Promise((done) => server.close(done));
  await rm(data, { recursive: true, force: true });
}
