import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
const data = await mkdtemp(join(tmpdir(), "df-input-queue-"));
const requests = [];
let release;
const gate = new Promise((resolve) => {
  release = resolve;
});
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  requests.push(JSON.parse(body));
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.write(
    `data: ${JSON.stringify({ choices: [{ delta: { content: requests.length === 1 ? "处理初始任务" : "已应用蓝色要求" } }] })}\n\n`,
  );
  if (requests.length === 1) await gate;
  res.end(
    'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\ndata: [DONE]\n\n',
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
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
  await page.evaluate(async (baseUrl) => {
    await window.modera.models.saveProfile({
      name: "fixture",
      protocol: "openai-chat",
      baseUrl,
      defaultModel: "fixture",
      models: ["fixture"],
    });
  }, `http://127.0.0.1:${server.address().port}/v1`);
  await page.reload();
  const input = page.getByRole("textbox", { name: "消息", exact: true });
  await input.fill("创建应用");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(() => requests.length).toBe(1);
  await input.fill("改成蓝色，保留原来的功能");
  await page
    .getByRole("button", { name: "追加指令，在下一安全边界处理", exact: true })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "待处理指令" }),
  ).toBeVisible();
  release();
  await expect(page.getByText("已应用蓝色要求", { exact: true })).toBeVisible();
  assert.equal(requests.length, 2);
  assert.equal(
    requests[1].messages.filter(
      (message) =>
        message.role === "user" &&
        message.content === "改成蓝色，保留原来的功能",
    ).length,
    1,
  );
  await expect(
    page.getByRole("status").filter({ hasText: "待处理指令" }),
  ).toHaveCount(0);
  console.log("Running input queue UI and next-round delivery passed.");
} finally {
  release();
  await app?.close();
  await new Promise((resolve) => server.close(resolve));
  await rm(data, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 200,
  });
}
