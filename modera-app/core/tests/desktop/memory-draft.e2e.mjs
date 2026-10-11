import { _electron as electron, expect } from "@playwright/test";
import { Worker } from "node:worker_threads";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { enableDefaultAgent } from "./agent-runtime.mjs";
import { pluginPath } from "../../tools/workspace-paths.mjs";

const data = await mkdtemp(join(tmpdir(), "df-memory-draft-"));
const artifacts = resolve("artifacts/desktop", `memory-draft-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
const launch = () =>
  electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
let app;
let skillId;
const loadedResults = [];
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const input = JSON.parse(body);
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  if (skillId) {
    const tool = input.messages.findLast((message) => message.role === "tool");
    if (!tool) {
      response.end(
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "load-skill", type: "function", function: { name: "skills_execute", arguments: JSON.stringify({ action: "read", skillId }) } }] }, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`,
      );
      return;
    }
    loadedResults.push(tool.content);
  }
  response.end(
    'data: {"choices":[{"delta":{"content":"Draft review session"}}]}\n\ndata: [DONE]\n\n',
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
try {
  app = await launch();
  let page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  await enableDefaultAgent(app, page);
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
    const session = await api.conversations
      .create(projectId)
      .then((result) => result.value);
    const profile = await api.models.saveProfile({
      name: "draft-fixture",
      protocol: "openai-chat",
      baseUrl,
      defaultModel: "fixture",
      models: ["fixture"],
    });
    window.draftEvents = [];
    api.runs.onEvent((event) => window.draftEvents.push(event));
    await api.runs.start({
      projectId,
      sessionId: session.id,
      content: "Review skill draft",
      selection: {
        profileId: profile.id,
        model: "fixture",
        reasoningEffort: "none",
      },
    });
    return { projectId, sessionId: session.id, profileId: profile.id };
  }, `http://127.0.0.1:${server.address().port}/v1`);
  await page.waitForFunction(() =>
    window.draftEvents.some((event) => event.type === "run.completed"),
  );
  await app.close();
  // Seed reviewed fixture data through the production DB worker; this test measures UI, not extraction quality.
  const worker = new Worker(
    pluginPath("memory", "dist", "database.worker.cjs"),
    {
      workerData: {
        databasePath: join(data, "plugin-storage/modera.memory/memory.sqlite"),
      },
    },
  );
  const call = (method, args) =>
    new Promise((resolve, reject) => {
      worker.once("message", (response) =>
        response.error
          ? reject(new Error(response.error))
          : resolve(response.result),
      );
      worker.once("error", reject);
      worker.postMessage({ id: 1, method, args });
    });
  try {
    await call("save", [
      {
        scope: `project:${state.projectId}`,
        text: "Configuration recovery",
        status: "active",
        source: JSON.stringify({
          sessionId: state.sessionId,
          messageId: "verification-fixture",
          experience: {
            failure: {
              text: "Configuration was missing",
              sourceId: "failure-fixture",
            },
            fix: {
              text: "Generate configuration for the selected project",
              sourceId: "fix-fixture",
            },
            verification: {
              text: "Targeted configuration test passed",
              sourceId: "verification-fixture",
            },
          },
        }),
      },
    ]);
    await call("close", []);
  } finally {
    await worker.terminate();
  }
  app = await launch();
  page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  await page.locator("button.conversation").first().click();
  await expect
    .poll(
      () =>
        page.evaluate(
          async (id) =>
            (await window.modera.plugins.uiList(id)).find(
              (item) => item.id === "modera.memory.panel",
            )?.launcher?.title,
          state.projectId,
        ),
      { timeout: 10000 },
    )
    .toBe("Memory");
  await page.getByRole("button", { name: "切换侧栏", exact: true }).click();
  await page.screenshot({ path: join(artifacts, "panel-launcher.png") });
  await page
    .locator(".panel-launcher .mu-action-tile")
    .filter({ hasText: "记忆" })
    .click();
  const panel = page.locator(".panel-dock");
  await panel.getByRole("button", { name: "编辑与详情", exact: true }).click();
  await panel
    .getByRole("button", { name: "生成 Skill 草稿", exact: true })
    .click();
  const draft = panel
    .locator(".plugin-document")
    .filter({ hasText: "Skill 草稿（未安装、未启用）" });
  await expect(draft).toContainText("Recovery procedure draft");
  await draft.getByRole("button", { name: "展开", exact: true }).click();
  await expect(draft).toHaveClass(/expanded/);
  await page.evaluate(() => {
    navigator.clipboard.writeText = async (text) => {
      window.copiedDraft = text;
    };
  });
  await draft.getByRole("button", { name: "复制", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.copiedDraft))
    .toContain("# Recovery procedure draft\n");
  await draft.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(artifacts, "draft.png") });
  await panel
    .getByRole("button", { name: "导出 SKILL.md", exact: true })
    .click();
  // Accept only the generated default path in the native picker; exercise the real installer.
  await app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = async (options) => {
      if (!options.defaultPath?.endsWith("SKILL.md"))
        throw new Error("Missing exported skill path");
      return { canceled: false, filePaths: [options.defaultPath] };
    };
  });
  await panel
    .getByRole("button", { name: "导入此 Skill（默认停用）", exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(async (projectId) => {
        const items = (await window.modera.plugins.list(projectId)).plugins;
        const installed = items.find((item) =>
          item.manifest.name.startsWith("memory-"),
        );
        return installed
          ? { installed: true, enabled: installed.effectiveEnabled }
          : null;
      }, state.projectId),
    )
    .toEqual({ installed: true, enabled: false });
  skillId = await page.evaluate(async (projectId) => {
    const api = window.modera;
    const installed = (await api.plugins.list(projectId)).plugins.find((item) =>
      item.manifest.name.startsWith("memory-"),
    );
    const plan = await api.plugins.prepareEnable(
      installed.manifest.id,
      projectId,
      true,
    );
    await api.plugins.setEnabled(
      installed.manifest.id,
      projectId,
      true,
      plan.value.token,
    );
    return installed.manifest.id;
  }, state.projectId);
  const loadSkill = async () => {
    const id = await page.evaluate(async (state) => {
      const api = window.modera;
      const session = await api.conversations
        .create(state.projectId)
        .then((result) => result.value);
      window.draftEvents = [];
      api.runs.onEvent((event) => window.draftEvents.push(event));
      await api.runs.start({
        projectId: state.projectId,
        sessionId: session.id,
        content: "Load the installed recovery skill",
        selection: {
          profileId: state.profileId,
          model: "fixture",
          reasoningEffort: "none",
        },
      });
      return session.id;
    }, state);
    await expect
      .poll(
        async () => {
          return page.evaluate(async (id) => {
            for (const request of await window.modera.approvals.list()) {
              if (
                request.sessionId === id &&
                request.call.name === "skills_execute"
              )
                await window.modera.approvals.resolve(request.id, true);
            }
            return window.draftEvents.some(
              (event) =>
                event.type === "run.completed" && event.sessionId === id,
            );
          }, id);
        },
        { timeout: 10000 },
      )
      .toBe(true);
  };
  await loadSkill();
  expect(loadedResults.at(-1)).toContain("Recovery procedure draft");
  await panel
    .getByRole("button", { name: "删除长期记忆", exact: true })
    .click();
  await expect(panel).toContainText("草稿来源已删除");
  await expect(panel).not.toContainText("Recovery procedure draft");
  await loadSkill();
  expect(loadedResults.at(-1)).toContain("Skill source unavailable or stale");
  expect(loadedResults.at(-1)).not.toContain("Recovery procedure draft");
  await writeFile(
    join(artifacts, "source-validation.json"),
    JSON.stringify({ data, skillId, loadedResults }, null, 2),
  );
  console.log("Memory draft desktop UI passed", data);
} catch (error) {
  const window = app?.windows()[0];
  if (window)
    console.error(
      "Draft fixture failure",
      data,
      await window.evaluate(() => window.draftEvents).catch(() => undefined),
    );
  throw error;
} finally {
  await app?.close();
  await new Promise((resolve) => server.close(resolve));
}
