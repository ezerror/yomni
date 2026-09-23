import { enableDefaultAgent } from "./agent-runtime.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
const data = await mkdtemp(join(tmpdir(), "df-run-pause-"));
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
    `data: ${JSON.stringify({ choices: [{ delta: { content: requests.length === 1 ? "当前请求执行中" : "已按新指令继续" } }] })}\n\n`,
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
  await enableDefaultAgent(app, page);
  await page.evaluate(
    (baseUrl) =>
      window.modera.models.saveProfile({
        name: "fixture",
        protocol: "openai-chat",
        baseUrl,
        defaultModel: "fixture",
        models: ["fixture"],
      }),
    `http://127.0.0.1:${server.address().port}/v1`,
  );
  await page.reload();
  await page.evaluate(() => {
    window.runEvents = [];
    window.modera.runs.onEvent((event) => window.runEvents.push(event));
  });
  const input = page.getByRole("textbox", { name: "消息", exact: true });
  await input.fill("开始测试");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(() => requests.length).toBe(1);
  await page
    .getByRole("button", { name: "当前步骤结束后暂停", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "取消暂停请求", exact: true }),
  ).toBeVisible();
  release();
  await expect(
    page.getByRole("button", { name: "恢复任务", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".conversation-activity.paused")).toBeVisible();
  assert.equal(requests.length, 1);
  const eventsBeforeReload = await page.evaluate(() => window.runEvents);
  assert.equal(
    eventsBeforeReload.some((event) => event.type === "run.completed"),
    false,
  );
  await page.reload();
  await expect(page.locator(".conversation-activity.paused")).toBeVisible();
  await page.getByTitle("开始测试", { exact: true }).click();
  await expect(
    page.getByRole("button", { name: "恢复任务", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("当前请求执行中", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    window.runEvents = [];
    window.modera.runs.onEvent((event) => window.runEvents.push(event));
  });
  await input.fill("请应用追加的要求");
  await page
    .getByRole("button", { name: "追加指令，在下一安全边界处理", exact: true })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "待处理指令" }),
  ).toBeVisible();
  assert.equal(requests.length, 1);
  await page.getByRole("button", { name: "恢复任务", exact: true }).click();
  await expect(page.getByText("已按新指令继续", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "发送", exact: true }),
  ).toBeVisible();
  assert.equal(requests.length, 2);
  assert.equal(
    requests[1].messages.filter(
      (message) =>
        message.role === "user" && message.content === "请应用追加的要求",
    ).length,
    1,
  );
  const events = [
    ...eventsBeforeReload,
    ...(await page.evaluate(() => window.runEvents)),
  ];
  assert.equal(new Set(events.map((event) => event.runId)).size, 1);
  assert.deepEqual(
    events
      .filter((event) => event.type === "run.pause")
      .map((event) => event.state),
    ["requested", "paused", "running"],
  );
  console.log(
    "Pause, queued input, conversation indicator and same-run resume passed in Electron.",
  );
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
