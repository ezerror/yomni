import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
const data = await mkdtemp(join(tmpdir(), "modera-renderers-"));
const plugins = bundledPluginPath("");
const replies = [];
let count = 0;
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const input = JSON.parse(body);
  const last = input.messages.at(-1);
  if (last.role === "tool") replies.push(JSON.parse(last.content));
  const index = count++;
  const delta =
    index === 0
      ? {
          tool_calls: [
            {
              index: 0,
              id: "question-1",
              type: "function",
              function: {
                name: "ask_user_question",
                arguments: JSON.stringify({
                  question: "选择展示风格",
                  options: ["卡片", "活动流"],
                  multiple: true,
                }),
              },
            },
          ],
        }
      : index === 2
        ? {
            tool_calls: [
              {
                index: 0,
                id: "terminal-1",
                type: "function",
                function: {
                  name: "terminal_execute",
                  arguments: JSON.stringify({
                    command:
                      process.platform === "win32"
                        ? '$a=Read-Host "NAME";Write-Output "HELLO_$a"'
                        : "read a; echo HELLO_$a",
                    interactive: true,
                    description: "测试组件输入",
                  }),
                },
              },
            ],
          }
        : {
            content:
              index === 1
                ? "回答已收到"
                : "终端已完成\n\n" +
                  Array.from(
                    { length: 60 },
                    (_, i) =>
                      `第 ${i + 1} 行：用于检查长对话滚动与输入框对齐。`,
                  ).join("\n\n"),
          };
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.end(
    `data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  MODERA_PLUGINS_DIR: plugins,
  MODERA_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env,
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.evaluate(
    (baseUrl) =>
      window.modera.models.saveProfile({
        name: "Fixture",
        protocol: "openai-chat",
        baseUrl,
        defaultModel: "test",
        models: ["test"],
        apiKey: "test-only",
      }),
    `http://127.0.0.1:${server.address().port}/v1`,
  );
  await page.reload();
  await page.getByRole("textbox", { name: "消息", exact: true }).fill("请提问");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const question = page.locator(".mu-agent-choice");
  await expect(question).toBeVisible({ timeout: 20000 });
  await question.getByRole("checkbox", { name: "活动流", exact: true }).check();
  await question.getByRole("textbox", { name: "补充回答" }).fill("保留输入");
  // Waiting interactions stay exposed; keyboard activation cannot hide the draft.
  const toggle = page.locator(".mu-agent-activity-toggle").last();
  await expect(toggle).toBeDisabled();
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(question.getByRole("textbox", { name: "补充回答" })).toHaveValue(
    "保留输入",
  );
  await question.getByRole("button", { name: "提交回答" }).click();
  await expect(page.getByText("回答已收到", { exact: true })).toHaveCount(1, {
    timeout: 15000,
  });
  await expect(
    page.getByText("回答已收到", { exact: true }).last(),
  ).toBeVisible();
  assert.deepEqual(replies[0].answers, ["活动流", "保留输入"]);
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("交互终端");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.locator(".mu-agent-tool-approval")).toBeVisible();
  await expect(
    page.locator(".mu-agent-tool-approval .mu-agent-tool-view"),
  ).toBeVisible();
  await page
    .locator(".mu-agent-tool-approval")
    .getByRole("button", { name: "允许", exact: true })
    .click();
  const terminal = page.getByRole("textbox", { name: "终端输入", exact: true });
  await expect(terminal).toBeEditable({ timeout: 20000 });
  await terminal.fill("Modera");
  await terminal.press("Enter");
  await expect(page.getByText("终端已完成", { exact: true })).toHaveCount(1, {
    timeout: 20000,
  });
  await expect(
    page.getByText("终端已完成", { exact: true }).last(),
  ).toBeVisible();
  await page.locator(".conversation-row").first().click({ button: "right" });
  await expect(page.locator(".mu-menu-panel")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".mu-menu-panel")).toBeHidden();
  await page.locator(".project-row").first().click({ button: "right" });
  await expect(page.locator(".mu-menu-panel")).toBeVisible();
  await page.keyboard.press("Escape");
  for (const width of [1400, 1100, 800]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect
      .poll(async () =>
        page.locator(".workspace").evaluate((node) => {
          const m = node.querySelector(".messages"),
            c = node.querySelector(".composer"),
            body = node.querySelector(".conversation-turn");
          const b = c.getBoundingClientRect(),
            r = body.getBoundingClientRect();
          return Math.max(
            Math.abs(r.left - b.left),
            Math.abs(r.right - b.right),
          );
        }),
      )
      .toBeLessThan(1);
  }
  await page.setViewportSize({ width: 1400, height: 1000 });
  for (const messageStyle of ["plain", "bubble"]) {
    await page.getByRole("button", { name: "设置", exact: true }).click();
    await page.getByRole("button", { name: "主题设置", exact: true }).click();
    await page
      .getByLabel("导入配置", { exact: true })
      .setInputFiles({
        name: "message-theme.json",
        mimeType: "application/json",
        buffer: Buffer.from(
          JSON.stringify({
            version: 2,
            mode: "dark",
            accent: "#3978f6",
            appearance: { messageStyle, execution: "cards" },
          }),
        ),
      });
    await expect(page.locator(".desktop-appearance")).toHaveAttribute(
      "data-message-style",
      messageStyle,
    );
    await page.reload();
    await expect(page.locator(".desktop-appearance")).toHaveAttribute(
      "data-message-style",
      messageStyle,
    );
    await page.getByRole("button", { name: "请提问", exact: true }).click();
    const content = page
      .locator(".workspace .message-row.user .message-content")
      .first();
    await expect(content).toBeAttached();
    if (messageStyle === "plain") {
      await expect(content).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expect(content).toHaveCSS("padding", "0px");
    } else {
      await expect(content).not.toHaveCSS(
        "background-color",
        "rgba(0, 0, 0, 0)",
      );
      await expect(content).not.toHaveCSS("padding", "0px");
    }
    await expect
      .poll(() =>
        page.locator(".workspace").evaluate((node) => {
          const a = node
              .querySelector(".conversation-turn")
              .getBoundingClientRect(),
            b = node.querySelector(".composer").getBoundingClientRect();
          return Math.max(
            Math.abs(a.left - b.left),
            Math.abs(a.right - b.right),
          );
        }),
      )
      .toBeLessThan(1);
  }
  assert.match(replies[1].output, /HELLO_Modera/);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: real plugin React question, preserved draft, approval preview, terminal input, and sidebar context menus; no renderer errors",
  );
} finally {
  await app?.close();
  await new Promise((done) => server.close(done));
}
