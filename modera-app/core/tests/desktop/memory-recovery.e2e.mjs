import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "df-memory-recovery-"));
const artifacts = resolve("artifacts/desktop", `memory-recovery-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
let extractionCalls = 0;
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const request = JSON.parse(body);
  const prompt = request.messages.map((message) => message.content).join("\n");
  const extracting = prompt.includes("Extract reusable project facts");
  if (extracting) extractionCalls++;
  const evidenceId = prompt.match(/"id":"([^"]+)"/)?.[1];
  const content = extracting
    ? JSON.stringify({
        memories: [{ text: "项目构建使用 pnpm", sourceId: evidenceId }],
      })
    : "已了解项目构建约定。";
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(
    `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: {"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":20}}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let app;
const launch = () =>
  electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
try {
  app = await launch();
  let page = await app.firstWindow();
  const state = await page.evaluate(async (baseUrl) => {
    const api = window.modera;
    const projectId = (await api.projects.list()).activeId;
    const plan = await api.plugins.prepareEnable(
      "modera.memory",
      projectId,
      true,
    );
    await api.plugins.setEnabled(
      "modera.memory",
      projectId,
      true,
      plan.value.token,
    );
    const profile = await api.models.saveProfile({
      name: "memory-fixture",
      protocol: "openai-chat",
      baseUrl,
      defaultModel: "fixture",
      models: ["fixture"],
    });
    const session = await api.conversations
      .create(projectId)
      .then((result) => result.value);
    window.memoryEvents = [];
    api.runs.onEvent((event) => window.memoryEvents.push(event));
    await api.runs.start({
      projectId,
      sessionId: session.id,
      content: "项目构建使用 pnpm",
      selection: {
        profileId: profile.id,
        model: "fixture",
        reasoningEffort: "none",
      },
    });
    return { projectId, sessionId: session.id };
  }, `http://127.0.0.1:${server.address().port}/v1`);
  await page.waitForFunction(() =>
    window.memoryEvents.some((event) => event.type === "run.completed"),
  );
  await page.evaluate(async ({ projectId }) => {
    const config = await window.modera.plugins.config(
      "modera.memory",
      projectId,
    );
    await window.modera.plugins.saveConfig({
      id: "modera.memory",
      projectId,
      revision: config.value.revision,
      overrides: { ...config.value.overrides, automaticLearning: true },
    });
  }, state);
  assert.equal(
    extractionCalls,
    0,
    "Extraction must start only after restart in this recovery test",
  );
  const pending = await page.evaluate(
    async ({ sessionId }) =>
      (
        await window.modera.conversations
          .get(sessionId)
          .then((result) => result.value)
      ).pendingObservations,
    state,
  );
  assert.equal(
    pending.length,
    1,
    "Completed message must retain a durable observation intent",
  );
  await app.close();
  await rename(
    join(data, "plugin-observations.json"),
    join(data, "plugin-observations.before-loss.json"),
  );
  app = await launch();
  page = await app.firstWindow();
  await expect.poll(() => extractionCalls, { timeout: 15000 }).toBe(1);
  const request = {
    id: "modera.memory.panel",
    sessionId: state.sessionId,
    locale: "zh-CN",
  };
  await expect
    .poll(
      async () =>
        JSON.stringify(
          await page.evaluate(
            (request) => window.modera.plugins.uiRequest(request),
            request,
          ),
        ),
      { timeout: 10000 },
    )
    .toContain("已提取 1 条候选");
  const view = await page.evaluate(
    (request) => window.modera.plugins.uiRequest(request),
    request,
  );
  assert.match(JSON.stringify(view), /输入 100 \/ 输出 20/);
  await expect
    .poll(async () =>
      page.evaluate(
        async ({ sessionId }) =>
          (
            await window.modera.conversations
              .get(sessionId)
              .then((result) => result.value)
          ).pendingObservations?.length ?? 0,
        state,
      ),
    )
    .toBe(0);
  await page.locator("button.conversation").first().click();
  await page.getByRole("button", { name: "记忆", exact: true }).click();
  await page.getByRole("button", { name: "编辑与详情", exact: true }).click();
  await page.getByRole("button", { name: "查看来源对话", exact: true }).click();
  const source = page.locator("[data-source-target]");
  await expect(source).toContainText("项目构建使用 pnpm");
  await expect(source).toBeFocused();
  await expect(
    page.getByRole("dialog", { name: "记忆", exact: true }),
  ).toHaveCount(0);
  const visible = await source.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= window.innerHeight;
  });
  assert.equal(visible, true, "Source message should be scrolled into view");
  await page.screenshot({ path: join(artifacts, "source-navigation.png") });
  await page.locator("button.conversation").first().click();
  await expect(source).toHaveCount(0);
  await page.getByRole("button", { name: "记忆", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "记忆", exact: true });
  await panel
    .getByRole("textbox", { name: "编辑记忆", exact: true })
    .fill("项目构建改用 npm");
  await panel.getByRole("button", { name: "保存修改", exact: true }).click();
  await expect(
    panel.getByRole("textbox", { name: "编辑记忆", exact: true }),
  ).toHaveValue("项目构建改用 npm");
  await panel
    .getByRole("button", { name: "查看版本历史", exact: true })
    .click();
  await expect(panel).toContainText("版本历史 · 第 1 页");
  await expect(panel).toContainText("v1 · candidate");
  await expect(panel).toContainText("v2 · active");
  await expect(panel).toContainText("项目构建使用 pnpm");
  await panel
    .getByRole("button", { name: "关闭版本历史", exact: true })
    .scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(artifacts, "revision-history.png") });
  await panel
    .getByRole("button", { name: "删除长期记忆", exact: true })
    .click();
  await expect(panel).toContainText("没有可访问的历史版本");
  await expect(panel).not.toContainText("项目构建使用 pnpm");
  await expect(panel).not.toContainText("项目构建改用 npm");
  await writeFile(
    join(artifacts, "recovery.json"),
    JSON.stringify({ data, extractionCalls, view }, null, 2),
  );
  console.log("Memory startup recovery passed", data);
} finally {
  await app?.close();
  await new Promise((resolve) => server.close(resolve));
}
