import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join, sep } from "node:path";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { enableDefaultAgent } from "./agent-runtime.mjs";

const root = await mkdtemp(join(tmpdir(), "modera-canvas-layers-"));
const data = join(root, "profile"),
  project = join(root, "project");
const artifacts = resolve(
  "artifacts/desktop/canvas-layers",
  new Date().toISOString().replace(/[:.]/g, "-"),
);
await mkdir(data);
await mkdir(project);
await mkdir(artifacts, { recursive: true });
await writeFile(
  join(data, "projects.json"),
  JSON.stringify({
    activeId: "default",
    items: [
      {
        id: "default",
        name: "Canvas fixture",
        path: project,
        source: "builtin",
      },
    ],
  }),
);
const answer =
  "This introduction describes the research question and its scope. The selected source provides evidence that can be independently checked. Context boundaries determine which upstream evidence enters the model request. Therefore unrelated history must remain outside the selected graph input. The original conversation retains all messages without rewriting the evidence. A separate display summary helps readers scan a large graph while preserving access to the complete response. Native tools and approvals continue to operate through the standard conversation workflow. FULL_END_MARKER remains available only in the original complete answer.";
const requests = [];
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const request = JSON.parse(body);
  requests.push(request);
  const summarizing = JSON.stringify(request.messages).includes(
    "Create display-only summaries",
  );
  const content = summarizing
    ? JSON.stringify({
        topic: "Context boundaries",
        takeaway: "Only selected graph evidence enters the request.",
        reason: "The full native conversation remains unchanged.",
        evidence: [2, 3, 4],
      })
    : answer;
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(
    `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let application,
  stage = "launch";
try {
  application = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      MODERA_PLUGINS_DIR: bundledPluginPath(""),
      MODERA_TRUSTED_CORE_PLUGINS_DIR: bundledPluginPath(""),
      MODERA_DEFAULT_CONFIG: resolve("core/config/default.yml"),
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await application.firstWindow({ timeout: 20000 });
  page.setDefaultTimeout(15000);
  await expect(page.locator(".workspace")).toBeVisible();
  await enableDefaultAgent(application, page);
  await page.evaluate(
    (baseUrl) =>
      window.modera.models.saveProfile({
        name: "Layer fixture",
        protocol: "openai-chat",
        baseUrl,
        defaultModel: "test",
        models: ["test"],
        apiKey: "test-only",
      }),
    `http://127.0.0.1:${server.address().port}/v1`,
  );
  await page.reload();
  await expect(page.locator(".workspace.new-conversation")).toBeVisible();
  const centered = () =>
    page.evaluate(() => {
      const workspace = document
        .querySelector(".workspace")
        .getBoundingClientRect();
      const composer = document
        .querySelector(".workspace > .composer-with-accessory")
        .getBoundingClientRect();
      return Math.abs(
        composer.y +
          composer.height / 2 -
          (workspace.y + 52 + (workspace.height - 52) / 2),
      );
    });
  stage = "home-centered";
  await writeFile(
    join(artifacts, "home-layout.json"),
    JSON.stringify(
      await page.evaluate(() => {
        const workspace = document.querySelector(".workspace"),
          composer = document.querySelector(
            ".workspace > .composer-with-accessory",
          );
        return {
          workspace: workspace.getBoundingClientRect().toJSON(),
          composer: composer.getBoundingClientRect().toJSON(),
          rows: getComputedStyle(workspace).gridTemplateRows,
          margin: getComputedStyle(composer).margin,
          children: [...workspace.children].map((child) => ({
            className: child.className,
            rect: child.getBoundingClientRect().toJSON(),
            display: getComputedStyle(child).display,
          })),
        };
      }),
      null,
      2,
    ),
  );
  assert.ok(
    (await centered()) < 4,
    `Home center distance: ${await centered()}`,
  );
  await page.screenshot({ path: join(artifacts, "home-centered.png") });
  await page.evaluate(async () => {
    for (const id of ["modera.interaction", "modera.canvas"]) {
      const ticket = await window.modera.plugins.prepareEnable(id, null, true);
      if (!ticket.ok) throw Error(JSON.stringify(ticket));
      const result = await window.modera.plugins.setEnabled(
        id,
        null,
        true,
        ticket.value.token,
      );
      if (!result.ok) throw Error(JSON.stringify(result));
    }
  });
  const nav = page.getByRole("navigation", { name: "工作台导航" });
  const canvas = nav.getByRole("button", { name: "思维画布", exact: true });
  await canvas.click();
  await expect(canvas.locator("[data-icon=network]")).toHaveCount(1);
  await expect(page.locator(".native-conversation-empty")).toBeVisible();
  stage = "canvas-project-switch";
  await page.locator(".composer-project-trigger").click();
  await page
    .locator(".composer-project-options")
    .getByRole("button", { name: "Canvas fixture", exact: true })
    .click();
  await expect(canvas).toHaveAttribute("aria-current", "page");
  await expect(
    page.locator(".native-workbench.native-conversation-empty"),
  ).toBeVisible();
  await expect(page.locator(".composer-project-trigger")).toContainText(
    "Canvas fixture",
  );
  assert.ok((await centered()) < 4);
  await page.screenshot({
    path: join(artifacts, "canvas-project-centered.png"),
  });
  const iframe = page.locator(".composer-workbench-frame > iframe");
  await expect(iframe).toBeAttached();
  const frame = await (await iframe.elementHandle()).contentFrame();
  const capture = (name) => page.screenshot({ path: join(artifacts, name) });
  stage = "generated-layers";
  await page
    .locator(".composer-with-accessory textarea")
    .fill("Which evidence should enter the model context?");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(frame.locator(".cv-turn")).toHaveCount(1);
  // Existing durable observations are dispatched on the host's one-minute replay cadence.
  await expect
    .poll(
      () =>
        frame.evaluate(
          async () =>
            (await window.moderaPlugin.snapshot()).view.data.nodeSummaries?.[0]
              ?.summary.kind,
        ),
      { timeout: 80000 },
    )
    .toBe("generated");
  await expect(frame.locator(".cv-turn-summary")).toContainText(
    "Only selected graph evidence",
  );
  await capture("node-summary.png");
  await frame.locator(".cv-turn-reading-tabs button").nth(1).click();
  await expect(frame.locator(".cv-turn-prose")).toContainText(
    "FULL_END_MARKER",
  );
  await capture("node-answer.png");
  await frame
    .getByRole("button", { name: "切换节点折叠", exact: true })
    .click();
  await expect(frame.locator(".cv-turn-excerpt")).toContainText(
    "Context boundaries determine",
  );
  await expect(frame.locator(".cv-turn-excerpt")).not.toContainText(
    "FULL_END_MARKER",
  );
  await capture("node-overview.png");
  await frame
    .getByRole("button", { name: "查看完整会话", exact: true })
    .click();
  await expect(page.locator(".native-detail-shell")).toContainText(
    "FULL_END_MARKER",
  );
  await page.screenshot({ path: join(artifacts, "native-full-details.png") });
  const snapshot = await frame.evaluate(() => window.moderaPlugin.snapshot());
  const original = await page.evaluate(
    (id) => window.modera.conversations.get(id),
    snapshot.view.data.transcripts[0].sessionId,
  );
  assert.equal(
    original.value.messages.find((message) => message.role === "assistant")
      .content,
    answer,
  );
  stage = "turn-session-semantics";
  await page
    .locator(".native-detail-shell textarea")
    .fill("SECOND_TURN_QUESTION");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(frame.locator(".cv-turn")).toHaveCount(2);
  await expect(
    frame.locator(".cv-turn").filter({ hasText: "SECOND_TURN_QUESTION" }),
  ).toContainText("同会话接续");
  await expect(
    frame.locator(".cv-turn").filter({ hasText: "SECOND_TURN_QUESTION" }),
  ).toContainText("第 2 轮");
  await page.getByRole("button", { name: "关闭会话详情", exact: true }).click();
  await frame
    .getByRole("button", { name: "查看完整会话", exact: true })
    .first()
    .click();
  await expect(
    page.locator(".native-detail-shell .conversation-turn"),
  ).toHaveCount(1);
  await expect(
    page.locator(".native-detail-shell .standard-conversation"),
  ).not.toContainText("SECOND_TURN_QUESTION");
  await page.getByRole("button", { name: "切换完整会话", exact: true }).click();
  await expect(
    page.locator(".native-detail-shell .conversation-turn"),
  ).toHaveCount(2);
  await expect(
    page.locator(".native-detail-shell .standard-conversation"),
  ).toContainText("SECOND_TURN_QUESTION");
  await page.getByRole("button", { name: "切换完整会话", exact: true }).click();
  await expect(
    page.locator(".native-detail-shell .conversation-turn"),
  ).toHaveCount(1);
  await page.screenshot({ path: join(artifacts, "native-current-turn.png") });
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      {
        simulatedProvider: true,
        stage,
        requests: requests.length,
        checks: [
          "home centered",
          "canvas centered",
          "project selection retains workbench",
          "network icon",
          "generated summary",
          "verbatim overview",
          "full answer",
          "native details preserve content",
        ],
      },
      null,
      2,
    ),
  );
  console.log(`Canvas display layers and turn scope passed: ${artifacts}`);
} catch (error) {
  await application
    ?.windows()[0]
    ?.screenshot({ path: join(artifacts, "failure.png") })
    .catch(() => {});
  await writeFile(
    join(artifacts, "failure.json"),
    JSON.stringify({ stage, error: String(error), requests }, null, 2),
  );
  throw error;
} finally {
  await application?.close();
  await new Promise((resolve) => server.close(resolve));
  assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
  await rm(root, { recursive: true, force: true });
}
