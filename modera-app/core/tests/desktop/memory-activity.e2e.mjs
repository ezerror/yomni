import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "df-memory-activity-"));
const artifacts = resolve("artifacts/desktop", `memory-activity-${Date.now()}`);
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
    await new Promise((resolve) => setTimeout(resolve, 500));
    const input = JSON.parse(prompt.slice(prompt.indexOf('{"truncated":')));
    const target = input.existing[0];
    content =
      extractionCalls > 1
        ? JSON.stringify({ memories: [] })
        : JSON.stringify({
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
  page.on("console", (message) => {
    if (message.type() === "error") console.log("Renderer:", message.text());
  });
  page.on("pageerror", (error) => console.log("Page error:", error.message));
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
    const initialConfig = await api.plugins.config("modera.memory", projectId);
    await api.plugins.saveConfig({
      id: "modera.memory",
      projectId,
      revision: initialConfig.value.revision,
      overrides: { ...initialConfig.value.overrides, automaticLearning: false },
    });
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
  await page.reload();
  const overlaySelector =
    'iframe[data-plugin-document="modera.memory.activity"]';
  const composerSelector =
    'iframe[data-plugin-document="modera.memory.extract"]';
  const overlay = page.frameLocator(overlaySelector);
  await page.locator("button.conversation").first().click();
  await expect(overlay.locator(".plugin-activity-edge.running")).toBeVisible({
    timeout: 75000,
  });
  const runningStarted = Date.now();
  const runningBounds = await overlay
    .locator(".plugin-activity-edge.running")
    .boundingBox();
  assert.equal(
    runningBounds.height,
    await page.evaluate(() => window.innerHeight),
  );
  assert.equal(
    runningBounds.width,
    await page.evaluate(() => window.innerWidth),
  );
  await expect(overlay.locator(".plugin-activity-edge")).toBeVisible();
  assert.equal(
    await overlay
      .locator(".plugin-activity-edge")
      .evaluate((el) => getComputedStyle(el).pointerEvents),
    "none",
  );
  await page.screenshot({ path: join(artifacts, "running.png") });
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(
    await overlay
      .locator(".plugin-activity-edge")
      .evaluate((el) => getComputedStyle(el).animationName),
    "none",
  );
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(overlay.getByText("记忆整理完成", { exact: true })).toBeVisible({
    timeout: 15000,
  });
  assert.ok(
    Date.now() - runningStarted >= 2800,
    "short extraction retains at least three seconds of visual feedback (poll tolerance)",
  );
  await expect(overlay.locator(".plugin-activity-edge")).toBeHidden();
  await page.screenshot({ path: join(artifacts, "completed.png") });
  await expect(overlay.getByText("记忆整理完成", { exact: true })).toBeHidden({
    timeout: 6500,
  });
  assert.equal(extractionCalls, 1);
  await page.evaluate(async (state) => {
    window.activityCompleted = false;
    window.modera.runs.onEvent((event) => {
      if (event.type === "run.completed") window.activityCompleted = true;
    });
    await window.modera.runs.start({
      projectId: state.projectId,
      sessionId: state.request.sessionId,
      content: "继续使用当前构建约定",
      selection: state.selection,
    });
  }, state);
  await page.waitForFunction(() => window.activityCompleted);
  await expect(page.locator(".plugin-background-activity.waiting")).toHaveCount(
    0,
  );
  const edge = overlay.locator(".plugin-activity-edge.waiting");
  await expect(edge).toBeVisible();
  const bounds = await edge.boundingBox();
  assert.equal(bounds.y, 0);
  assert.equal(bounds.width, await page.evaluate(() => window.innerWidth));
  assert.equal(bounds.height, 3);
  await page.screenshot({ path: join(artifacts, "countdown.png") });
  // Manual extraction works with automatic learning disabled and uses the real composer.
  await page.evaluate(async (state) => {
    const config = await window.modera.plugins.config(
      "modera.memory",
      state.projectId,
    );
    await window.modera.plugins.saveConfig({
      id: "modera.memory",
      projectId: state.projectId,
      revision: config.value.revision,
      overrides: { ...config.value.overrides, automaticLearning: false },
    });
  }, state);
  await page.locator("button.conversation").first().click();
  const lever = page
    .frameLocator(composerSelector)
    .getByRole("button", { name: "提取记忆", exact: true });
  await expect(lever).toBeEnabled();
  assert.equal(
    await page.locator(".plugin-lever").count(),
    0,
    "host DOM does not contain plugin controls",
  );
  assert.equal(
    await page
      .locator(overlaySelector)
      .evaluate((el) => getComputedStyle(el.parentElement).pointerEvents),
    "none",
  );
  assert.equal(
    await lever.evaluate(() => {
      try {
        void parent.document.body;
        return false;
      } catch {
        return true;
      }
    }),
    true,
    "guest cannot access host DOM",
  );
  assert.equal(
    await lever.evaluate(() => typeof window.modera),
    "undefined",
    "guest has no host preload",
  );
  await page.screenshot({ path: join(artifacts, "lever-idle.png") });
  await lever.click();
  await expect(lever).toBeDisabled();
  await expect(overlay.locator(".plugin-activity-edge.running")).toBeVisible();
  await page.screenshot({ path: join(artifacts, "lever-running.png") });
  await expect(overlay.getByText("记忆整理完成", { exact: true })).toBeVisible({
    timeout: 15000,
  });
  assert.equal(extractionCalls, 2);
  await expect(lever).toBeEnabled();
  // Same persisted evidence is idempotent, but still gives completion feedback.
  await lever.click();
  await expect(overlay.locator(".plugin-activity-edge.running")).toBeVisible();
  await expect(overlay.getByText("记忆整理完成", { exact: true })).toBeVisible({
    timeout: 15000,
  });
  assert.equal(extractionCalls, 2);
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(900, 700),
  );
  const leverBounds = await lever.boundingBox();
  assert.ok(
    leverBounds.x + leverBounds.width <=
      (await page.evaluate(() => innerWidth)),
  );
  await page.screenshot({ path: join(artifacts, "lever-compact.png") });
  await page.evaluate(
    async (state) =>
      window.modera.plugins.setEnabled("modera.memory", state.projectId, false),
    state,
  );
  await expect(page.locator(composerSelector)).toHaveCount(0);
  await expect(page.locator(overlaySelector)).toHaveCount(0);
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify({
      extractionCalls,
      running: true,
      completion: true,
      reducedMotion: true,
      nonBlocking: true,
      fullPerimeter: true,
      minimumDuration: true,
      waitingLabelHidden: true,
      manualExtraction: true,
      manualIdempotence: true,
      compactLayout: true,
      disableCleanup: true,
    }),
  );
  console.log("Memory activity desktop passed", artifacts);
} finally {
  await app?.close();
  await new Promise((resolve) => server.close(resolve));
}
