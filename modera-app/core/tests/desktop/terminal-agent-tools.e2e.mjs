import { createTestRenderer } from "./dev-renderer.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { enableDefaultAgent } from "./agent-runtime.mjs";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
const data = await mkdtemp(join(tmpdir(), "pal-terminal-agent-"));
const artifacts = resolve(
  "artifacts/desktop/terminal-agent-tools",
  String(Date.now()),
);
await mkdir(artifacts, { recursive: true });
let count = 0,
  app,
  logs = "";
// Development React StrictMode is the default: production-only runs miss the mount replay.
const requests = [];
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  if (req.url.endsWith("/models")) {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ data: [{ id: "test" }] }));
    return;
  }
  requests.push(JSON.parse(body));
  const index = count++;
  const results = requests
    .flatMap((r) => r.messages ?? [])
    .filter((m) => m.role === "tool")
    .map((m) => {
      try {
        return JSON.parse(m.content);
      } catch {
        return {};
      }
    });
  const tabId = results.find((r) => r.tabId)?.tabId;
  const operations = [
    ["terminal_open", { cwd: "." }],
    ["terminal_send", { tabId, input: "echo AGENT_PTY_OK" }],
    ["terminal_resize", { tabId, cols: 120, rows: 40 }],
    ["terminal_wait", { tabId, idleMs: 500, timeoutMs: 2000 }],
    ["terminal_read", { tabId, cursor: 0 }],
    ["terminal_focus", { tabId }],
    ["terminal_list", {}],
    ["terminal_close", { tabId }],
  ];
  const step = index;
  const [name, args] = operations[step] ?? operations[0];
  const delta =
    index < operations.length
      ? {
          tool_calls: [
            {
              index: 0,
              id: `agent-call-${step}`,
              type: "function",
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        }
      : { content: `步骤${step}完成` };
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(
    `data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const renderer = await createTestRenderer(data);
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      ELECTRON_RENDERER_URL: renderer?.resolvedUrls.local[0] ?? "",
    },
  });
  app.process().stdout.on("data", (b) => {
    logs += b;
  });
  app.process().stderr.on("data", (b) => {
    logs += b;
  });
  let page = await app.firstWindow();
  await page.waitForFunction(() => !!window.modera);
  if (
    await page.evaluate(
      async () => (await window.modera.userAccounts.session()).setupRequired,
    )
  ) {
    await page.evaluate(
      (password) =>
        window.modera.userAccounts.setup({
          username: "slots",
          displayName: "Slots",
          password,
        }),
      randomUUID(),
    );
  }
  await expect
    .poll(
      async () => {
        for (const candidate of app.windows()) {
          if (
            await candidate
              .locator(".workspace")
              .isVisible()
              .catch(() => false)
          ) {
            page = candidate;
            return true;
          }
        }
        return false;
      },
      { timeout: 60000 },
    )
    .toBe(true);
  page.setDefaultTimeout(20000);
  await page.locator(".workspace").waitFor();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await enableDefaultAgent(app, page);
  await page.evaluate(async (baseUrl) => {
    const ticket = await window.modera.plugins.prepareEnable(
      "pal.terminal",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "pal.terminal",
      null,
      true,
      ticket.value.token,
    );
    await window.modera.models.saveProfile({
      name: "Fixture",
      protocol: "openai-chat",
      baseUrl,
      defaultModel: "test",
      models: ["test"],
      apiKey: "test-only",
    });
  }, `http://127.0.0.1:${server.address().port}/v1`);
  await page.reload();
  const send = async (text) => {
    await page.getByRole("textbox", { name: "消息", exact: true }).fill(text);
    await page.getByRole("button", { name: "发送", exact: true }).click();
  };
  await send("依次执行终端全部操作");
  for (let step = 0; step < 8; step++) {
    const approval = page.locator(".mu-agent-tool-approval");
    await expect(approval).toBeVisible();
    await approval
      .getByRole("button", { name: /^(允许|允许本次|Allow|Allow once)$/ })
      .click();
    await expect.poll(() => count).toBe(step + 2);
    const result = requests
      .at(-1)
      .messages.filter((m) => m.role === "tool")
      .at(-1);
    const value = JSON.parse(result.content);
    assert.equal(
      value.error,
      undefined,
      `step ${step}: ${JSON.stringify(value)}`,
    );
    console.log(
      `Agent terminal step ${step}: ${JSON.stringify(value).slice(0, 180)}`,
    );
  }
  await expect(page.locator(".send-button")).toHaveAttribute("title", "发送");
  // All eight PTY operations now render through the plugin's own result slot.
  for (const toggle of await page.locator(".mu-agent-activity-toggle").all()) {
    if ((await toggle.getAttribute("aria-expanded")) === "false")
      await toggle.click();
  }
  await expect(page.locator(".terminal-tool-presentation")).toHaveCount(8, {
    timeout: 15000,
  });
  await expect(
    page.locator(".terminal-tool-presentation .mu-tool-execution-badge"),
  ).toHaveText([
    "打开交互终端",
    "向终端发送输入",
    "调整终端大小",
    "等待终端空闲",
    "读取终端",
    "聚焦终端",
    "列出终端",
    "关闭终端",
  ]);
  await expect(
    page
      .locator(".terminal-tool-presentation .mu-tool-execution-target")
      .nth(1),
  ).toContainText("发送输入");
  assert.deepEqual(errors, []);
  console.log(
    "Agent terminal open/send/resize/wait/read/focus/list/close passed across tool calls.",
  );
} catch (error) {
  await writeFile(join(artifacts, "failure.log"), logs + "\n" + error.stack);
  const page = app
    ?.windows()
    .find(
      (w) =>
        w.url().endsWith("/renderer/index.html") ||
        (!!renderer && w.url().startsWith(renderer.resolvedUrls.local[0])),
    );
  await page
    ?.screenshot({ path: join(artifacts, "failure.png") })
    .catch(() => {});
  await writeFile(
    join(artifacts, "failure.html"),
    (await page?.content()) ?? "",
  );
  throw error;
} finally {
  await app?.close();
  await renderer?.close();
  await new Promise((done) => server.close(done));
  await rm(data, { recursive: true, force: true });
}
