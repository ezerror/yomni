import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, writeFile, mkdir, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
const data = await mkdtemp(join(tmpdir(), "df-question-ui-"));
const artifacts = resolve("artifacts/desktop/interaction");
await mkdir(artifacts, { recursive: true });
await writeFile(
  join(data, "plugins.json"),
  JSON.stringify({
    installed: [],
    global: { "modera.interaction": true },
    projects: {},
  }),
);
const questions = [
  {
    question: "接下来优先实现哪些能力？",
    options: ["文件检索", "用户交互", "网页抓取"],
    multiple: true,
  },
  { question: "选择一个默认主题", options: ["浅色", "深色"] },
  { question: "填写你希望补充的说明" },
  { question: "这次可以取消回答", options: ["继续", "稍后"] },
];
let requests = 0;
const results = [];
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const count = requests++;
  const last = JSON.parse(body).messages.at(-1);
  if (last.role === "tool") results.push(JSON.parse(last.content));
  const delta =
    count % 2 === 0
      ? {
          tool_calls: [
            {
              index: 0,
              id: `q-${count}`,
              type: "function",
              function: {
                name: "ask_user_question",
                arguments: JSON.stringify(questions[count / 2]),
              },
            },
          ],
        }
      : { content: `已收到第 ${Math.floor(count / 2) + 1} 次回复` };
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
  if (count === 1) await new Promise((done) => setTimeout(done, 1200));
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
  const page = await app.firstWindow(),
    errors = [];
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
  await expect(page.locator(".context-usage")).toHaveCount(0);
  for (let i = 0; i < questions.length; i++) {
    await page
      .getByPlaceholder("告诉 Modera 你想完成什么……")
      .fill("请向我提问");
    await page.getByRole("button", { name: "发送", exact: true }).click();
    const form = page.locator(".plugin-choice-form");
    await expect(form).toBeVisible();
    await expect(page.locator(".context-usage")).toBeVisible();
    const widths = await form.evaluate((el) => [
      el.clientWidth,
      el.closest(".plugin-tool-result").clientWidth,
    ]);
    assert.ok(widths[0] >= widths[1] - 2);
    await expect(page.locator(".conversation-activity.waiting")).toHaveCount(1);
    await expect(page.locator(".tool-approval")).toHaveCount(0);
    assert.equal(requests, i * 2 + 1);
    await expect(form.getByRole("button", { name: "提交回答" })).toBeDisabled();
    if (i === 0) {
      await form
        .getByRole("checkbox", { name: "文件检索", exact: true })
        .check();
      await form
        .getByRole("checkbox", { name: "用户交互", exact: true })
        .check();
      await form.getByRole("textbox").fill("优先保证插件独立");
      await page.screenshot({ path: join(artifacts, "question.png") });
    } else if (i === 1) {
      await form.getByRole("radio", { name: "深色", exact: true }).check();
      await form.getByRole("radio", { name: "浅色", exact: true }).check();
      await expect(
        form.getByRole("radio", { name: "深色", exact: true }),
      ).not.toBeChecked();
    } else if (i === 2)
      await form.getByRole("textbox").fill("无需新增顶部按钮");
    if (i === 3)
      await page.getByRole("button", { name: "取消回答", exact: true }).click();
    else
      await form.getByRole("button", { name: "提交回答", exact: true }).click();
    await expect(
      page.getByText(`已收到第 ${i + 1} 次回复`, { exact: true }),
    ).toBeVisible();
    if (i === 0) {
      // Unphased streaming text must not temporarily collapse prior process rows.
      const timeline = page.locator(".process-toggle").last();
      await expect(timeline).toHaveAttribute("aria-expanded", "true");
      await timeline.click();
      await timeline.click();
      await expect(page.locator(".process-timeline.running")).toHaveCount(0);
      await expect(timeline).toHaveAttribute("aria-expanded", "true");
      await timeline.click();
    }
    await expect(form).toHaveCount(0);
    if (i === 0) {
      await page.locator(".process-toggle").last().click();
      await page.locator(".process-group-toggle").last().click();
      await page.locator(".tool-node > summary").last().click();
      await expect(page.locator(".plugin-choice-option.selected")).toHaveCount(
        2,
      );
      await expect(
        page.locator(".plugin-choice-form input").first(),
      ).toBeDisabled();
      await page.waitForTimeout(250);
      await page.screenshot({ path: join(artifacts, "answered.png") });
      await page.locator(".process-toggle").last().click();
    }
    assert.equal(requests, i * 2 + 2);
  }
  assert.deepEqual(results[0].answers, [
    "文件检索",
    "用户交互",
    "优先保证插件独立",
  ]);
  assert.deepEqual(results[1].answers, ["浅色"]);
  assert.deepEqual(results[2].answers, ["无需新增顶部按钮"]);
  assert.equal(results[3].cancelled, true);
  assert.deepEqual(errors, []);
  await page.reload();
  await expect(page.locator(".plugin-choice-form")).toHaveCount(0);
  console.log(
    "User interaction desktop passed: no approval/polling, multi/single/text/cancel, history reload.",
  );
} finally {
  await app?.close();
  await new Promise((done) => server.close(done));
  await rm(data, { recursive: true, force: true });
}
