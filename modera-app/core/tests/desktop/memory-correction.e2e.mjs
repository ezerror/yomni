import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "df-memory-correction-"));
const artifacts = resolve(
  "artifacts/desktop",
  `memory-correction-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
let extractionCalls = 0;
const recallRequests = [];
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const request = JSON.parse(body);
  const prompt = request.messages.map((message) => message.content).join("\n");
  if (!prompt.includes("Extract reusable project facts"))
    recallRequests.push(request);
  let content = "已了解新的构建约定。";
  if (prompt.includes("Extract reusable project facts")) {
    extractionCalls++;
    const input = JSON.parse(prompt.slice(prompt.indexOf('{"truncated":')));
    const target = input.existing[0];
    content = JSON.stringify({
      memories: [
        {
          text: "项目构建改用 npm",
          sourceId: input.evidence[0].id,
          replaces: { id: target.id, revision: target.revision },
        },
      ],
    });
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(
    `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`,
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
      name: "correction-fixture",
      protocol: "openai-chat",
      baseUrl,
      defaultModel: "fixture",
      models: ["fixture"],
    });
    const session = await api.conversations
      .create(projectId)
      .then((result) => result.value);
    const request = {
      id: "modera.memory.panel",
      sessionId: session.id,
      locale: "zh-CN",
    };
    await api.plugins.uiRequest({
      ...request,
      action: { id: "addProject", value: "项目构建使用 pnpm" },
    });
    window.correctionEvents = [];
    api.runs.onEvent((event) => window.correctionEvents.push(event));
    await api.runs.start({
      projectId,
      sessionId: session.id,
      content: "项目构建不再使用 pnpm，改用 npm",
      selection: {
        profileId: profile.id,
        model: "fixture",
        reasoningEffort: "none",
      },
    });
    return {
      projectId,
      request,
      selection: {
        profileId: profile.id,
        model: "fixture",
        reasoningEffort: "none",
      },
    };
  }, `http://127.0.0.1:${server.address().port}/v1`);
  await page.waitForFunction(() =>
    window.correctionEvents.some((event) => event.type === "run.completed"),
  );
  await page.evaluate(async ({ projectId }) => {
    const api = window.modera;
    const config = await api.plugins.config("modera.memory", projectId);
    await api.plugins.saveConfig({
      id: "modera.memory",
      projectId,
      revision: config.value.revision,
      overrides: { ...config.value.overrides, automaticLearning: true },
    });
  }, state);
  await app.close();
  app = await launch();
  page = await app.firstWindow();
  await expect
    .poll(
      async () =>
        JSON.stringify(
          await page.evaluate(
            (request) => window.modera.plugins.uiRequest(request),
            state.request,
          ),
        ),
      { timeout: 15000 },
    )
    .toContain("更正建议");
  await page.locator("button.conversation").first().click();
  await page.getByRole("button", { name: "记忆", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "记忆", exact: true });
  await expect(panel).toContainText("确认后替代 v1「项目构建使用 pnpm」");
  await expect(
    panel.getByRole("textbox", { name: "编辑记忆", exact: true }),
  ).toHaveCount(0);
  await page.screenshot({ path: join(artifacts, "candidates.png") });
  await panel.getByRole("button", { name: "确认使用", exact: true }).click();
  await expect(panel).toContainText("已替代");
  await expect(
    panel.getByRole("button", { name: "确认使用", exact: true }),
  ).toHaveCount(0);
  assert.equal(extractionCalls, 1);
  await page.screenshot({ path: join(artifacts, "confirmed.png") });
  const view = await page.evaluate(
    (request) => window.modera.plugins.uiRequest(request),
    state.request,
  );
  await page.evaluate(async ({ projectId, selection }) => {
    const api = window.modera;
    const session = await api.conversations
      .create(projectId)
      .then((result) => result.value);
    window.correctionRecallEvents = [];
    api.runs.onEvent((event) => window.correctionRecallEvents.push(event));
    await api.runs.start({
      projectId,
      sessionId: session.id,
      content: "项目构建方式是什么？",
      selection,
    });
  }, state);
  await page.waitForFunction(() =>
    window.correctionRecallEvents.some(
      (event) => event.type === "run.completed",
    ),
  );
  const injected = recallRequests
    .at(-1)
    .messages.filter(
      (message) =>
        typeof message.content === "string" &&
        message.content.startsWith("Historical plugin context"),
    );
  assert.equal(injected.length, 1);
  assert.match(injected[0].content, /项目构建改用 npm/);
  assert.doesNotMatch(injected[0].content, /项目构建使用 pnpm/);
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify({ data, extractionCalls, view }, null, 2),
  );
  console.log("Memory correction desktop passed", data);
} finally {
  await app?.close();
  await new Promise((resolve) => server.close(resolve));
}
