import { enableDefaultAgent } from "./agent-runtime.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "df-recovery-ui-"));
const requests = [];
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  requests.push(JSON.parse(body));
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(
    'data: {"choices":[{"delta":{"content":"已读取中断状态"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let app;
try {
  const id = randomUUID(),
    now = new Date().toISOString(),
    interruptedRunId = randomUUID();
  const run = {
    version: 1,
    runId: interruptedRunId,
    status: "paused",
    phase: "tool",
    startedAt: now,
    updatedAt: now,
  };
  const summary = {
    id,
    projectId: "default",
    title: "中断恢复测试",
    updatedAt: now,
    run,
  };
  await mkdir(join(data, "sessions", "conversations"), { recursive: true });
  await writeFile(
    join(data, "sessions", "index.json"),
    JSON.stringify([summary]),
  );
  await writeFile(
    join(data, "sessions", "conversations", `${id}.json`),
    JSON.stringify({
      ...summary,
      createdAt: now,
      messages: [
        { id: "u", role: "user", content: "测试任务", createdAt: now },
      ],
      toolExecution: {
        version: 1,
        runId: interruptedRunId,
        assistant: {
          id: "a",
          role: "assistant",
          content: "",
          createdAt: now,
          toolCalls: [{ id: "c", name: "test_write", input: {} }],
        },
        dispatched: ["c"],
        results: [],
      },
    }),
  );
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
  await page.getByTitle("中断恢复测试", { exact: true }).click();
  await expect(page.getByText(/任务执行状态已中断/)).toBeVisible();
  await expect(
    page.getByText("上次任务在工具执行期间中断", { exact: true }),
  ).toBeVisible();
  assert.equal(requests.length, 0);
  await page
    .getByRole("button", { name: "检查状态并继续", exact: true })
    .click();
  await expect(page.getByText("已读取中断状态", { exact: true })).toBeVisible();
  assert.equal(requests.length, 1);
  const result = requests[0].messages.find(
    (message) => message.role === "tool",
  );
  assert.equal(JSON.parse(result.content).error.code, "EXECUTION_UNKNOWN");
  const saved = await page.evaluate(
    (id) => window.modera.conversations.get(id).then((result) => result.value),
    id,
  );
  assert.equal(saved.toolExecution, undefined);
  assert.equal(saved.run.status, "completed");
  await expect(
    page.getByRole("button", { name: "检查状态并继续", exact: true }),
  ).toHaveCount(0);
  console.log(
    "Interrupted tool notice and explicit resume through Electron passed.",
  );
} finally {
  await app?.close();
  await new Promise((resolve) => server.close(resolve));
  await rm(data, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 200,
  });
}
