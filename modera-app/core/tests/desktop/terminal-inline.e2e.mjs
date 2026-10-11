import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "modera-inline-"));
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
const server = createServer(async (request, response) => {
  for await (const _ of request) {
    /* consume request */
  }
  const count = requests++;
  const name = "terminal_execute";
  const args =
    count === 0 || count === 4
      ? {
          command:
            process.platform === "win32"
              ? '$a=Read-Host "1";$b=Read-Host "2";$c=Read-Host "3";Write-Output "$a | $b | $c"'
              : 'read a; read b; read c; echo "$a | $b | $c"',
          description: "读取三个输入后输出",
          interactive: true,
        }
      : {
          command:
            process.platform === "win32"
              ? "Write-Output 'BACKGROUND_READY'; Start-Sleep -Seconds 60"
              : "echo BACKGROUND_READY; sleep 60",
          description: "后台服务测试",
          background: true,
        };
  const delta =
    count % 2 === 0
      ? {
          tool_calls: [
            {
              index: 0,
              id: `inline-${count}`,
              type: "function",
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        }
      : { content: "已启动，可以直接在卡片中操作。" };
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
  const send = async (message) => {
    await page
      .getByRole("textbox", { name: "消息", exact: true })
      .fill(message);
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await page
      .locator(".tool-approval")
      .getByRole("button", { name: "允许本次", exact: true })
      .click();
  };
  await send("读取三个输入后输出");
  const pty = page.locator(".plugin-tool-result").first();
  await expect(pty.getByRole("textbox")).toBeVisible();
  for (const value of ["甲", "b"]) {
    await pty.getByRole("textbox").fill(value);
    await pty.getByRole("button", { name: "发送输入", exact: true }).click();
    await expect(pty.getByRole("textbox")).toHaveValue("");
    assert.equal(requests, 1);
    await expect(page.locator(".tool-node.running")).toHaveCount(1);
    await expect(page.locator(".tool-approval")).toHaveCount(0);
  }
  await page.screenshot({ path: join(artifacts, "pty-inline.png") });
  // Forged tool payload must not change the host-bound terminal selection.
  const spoofed = await page.evaluate(async () => {
    const project = await window.modera.projects.list();
    const [conversation] = await window.modera.conversations
      .list(project.activeId)
      .then((result) => result.value);
    try {
      await window.modera.plugins.uiRequest({
        id: "modera.terminal.result",
        sessionId: conversation.id,
        locale: "zh-CN",
        toolCallId: "nonexistent",
        tool: {
          name: "terminal_execute",
          input: {},
          result: '{"sessionId":"fake"}',
        },
        action: { id: "input", value: "FORGED" },
      });
      return false;
    } catch {
      return true;
    }
  });
  assert.equal(spoofed, true);
  await pty.getByRole("textbox").fill("c");
  await pty.getByRole("button", { name: "发送输入", exact: true }).click();
  await expect.poll(() => requests).toBe(2);
  const revealLast = async () => {
    await expect(page.locator(".process-toggle").last()).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await page.locator(".process-toggle").last().click();
    await page.locator(".tool-node > summary").last().click();
  };
  await revealLast();
  await expect(pty.locator(".plugin-console-output")).toContainText(
    "甲 | b | c",
  );
  await expect(pty.getByRole("textbox")).toHaveCount(0);
  await send("启动后台任务");
  await expect.poll(() => requests).toBe(4);
  await expect(page.locator(".conversation-background")).toHaveCount(1);
  await page.locator(".conversation-background > summary").click();
  await expect(page.locator(".background-popover")).toContainText(
    "BACKGROUND_READY",
  );
  await revealLast();
  const background = page.locator(".plugin-tool-result").last();
  await expect(background).toContainText("PID");
  await expect(background.locator(".plugin-console-output")).toContainText(
    "BACKGROUND_READY",
    { timeout: 15000 },
  );
  await page.screenshot({ path: join(artifacts, "background.png") });
  await background
    .getByRole("button", { name: "停止后台任务", exact: true })
    .click();
  await expect(background).toContainText("已取消", { timeout: 15000 });
  await expect(page.locator(".conversation-background")).toHaveCount(0);
  await background
    .getByRole("button", { name: "查看日志", exact: true })
    .click();
  await expect(
    background.locator("pre").filter({ hasText: "BACKGROUND_READY" }).last(),
  ).toBeVisible();
  await page.screenshot({ path: join(artifacts, "background-logs.png") });
  await page.keyboard.press("Escape");
  await send("再执行一次并终止");
  const cancelled = page.locator(".plugin-tool-result").last();
  await expect(cancelled.getByRole("textbox")).toBeVisible();
  assert.equal(requests, 5);
  await cancelled.getByRole("button", { name: "终止", exact: true }).click();
  await expect.poll(() => requests).toBe(6);
  await expect(page.locator(".tool-node.running")).toHaveCount(0);
  assert.deepEqual(errors, []);
  assert.equal(
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu()),
    null,
  );
  console.log(
    "Single-call interactive passed: three Read-Host inputs, no model polling, no repeated approval, Chinese input, stop and background regression.",
  );
} finally {
  await app?.close();
  await new Promise((done) => server.close(done));
  await rm(data, { recursive: true, force: true });
}
