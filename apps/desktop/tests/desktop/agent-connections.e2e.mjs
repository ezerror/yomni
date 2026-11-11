import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const data = await mkdtemp(join(tmpdir(), "pal-connections-"));
let app;
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: { ...process.env, YOMNI_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(window.pal));
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "模型", exact: true })
    .click();
  await page.getByRole("tab", { name: "本地 CLI", exact: true }).click();
  await page.getByRole("button", { name: "添加 CLI", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await page
    .getByLabel("CLI 程序路径", { exact: true })
    .fill(
      (process.env.YOMNI_CODEX_PATH ?? process.env.PAL_CODEX_PATH) || "codex",
    );
  await page
    .getByRole("button", { name: "检测连接并获取模型", exact: true })
    .click();
  await expect(page.locator(".connection-model-option").first()).toBeVisible({
    timeout: 45000,
  });
  await page.locator(".connection-model-option input").first().check();
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const connections = await page.evaluate(() => window.pal.connections.list());
  expect(connections).toHaveLength(1);
  expect(connections[0].models).toHaveLength(1);
  const profiles = await page.evaluate(() => window.pal.models.listProfiles());
  expect(profiles[0].connection.kind).toBe("agent");
  expect(
    profiles[0].modelConfigurations[connections[0].models[0]].reasoningEfforts
      .length,
  ).toBeGreaterThan(0);
  await mkdir(resolve("outputs/agent-connections-review"), { recursive: true });
  await page.screenshot({
    path: resolve("outputs/agent-connections-review/connections.png"),
  });
  await page.getByRole("button", { name: "返回对话", exact: true }).click();
  await page
    .getByRole("button", { name: "模型与思考设置", exact: true })
    .click();
  await page.locator(".model-menu-row").first().click();
  await expect(
    page.getByRole("button", {
      name: `${connections[0].models[0]} · Codex CLI`,
      exact: true,
    }),
  ).toBeVisible();
  if ((process.env.YOMNI_CODEX_LIVE ?? process.env.PAL_CODEX_LIVE) === "1") {
    const result = await page.evaluate(async () => {
      const [profile] = await window.pal.models.listProfiles();
      const conversation = await window.pal.conversations
        .create("default")
        .then((result) => result.value);
      const selection = {
        profileId: profile.id,
        model: profile.models[0],
        reasoningEffort:
          profile.modelConfigurations[profile.models[0]].reasoningEfforts[0],
        cliReasoning: profile.modelConfigurations[
          profile.models[0]
        ].cliReasoningOptions?.find((option) => option.id === "medium")?.id,
      };
      async function turn(content) {
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            off();
            reject(new Error("Live CLI smoke timed out"));
          }, 120000);
          const off = window.pal.runs.onEvent((event) => {
            if (event.sessionId !== conversation.id) return;
            if (event.type === "run.completed") {
              clearTimeout(timer);
              off();
              resolve(event.message.content);
            }
            if (event.type === "run.failed") {
              clearTimeout(timer);
              off();
              reject(new Error(event.message));
            }
          });
          window.pal.runs
            .start({
              sessionId: conversation.id,
              projectId: "default",
              selection,
              content,
            })
            .catch((error) => {
              clearTimeout(timer);
              off();
              reject(error);
            });
        });
      }
      const first = await turn(
        "Reply with only OK. Do not use tools, read files, or modify anything.",
      );
      const second = await turn(
        "Reply with only RESUMED. Do not use tools, read files, or modify anything.",
      );
      const queued = await new Promise(async (resolve, reject) => {
        const answers = [];
        const timer = setTimeout(() => {
          off();
          reject(new Error("Live queued CLI smoke timed out"));
        }, 120000);
        const off = window.pal.runs.onEvent((event) => {
          if (event.sessionId !== conversation.id) return;
          if (event.type === "run.failed") {
            clearTimeout(timer);
            off();
            reject(new Error(event.message));
          }
          if (event.type === "run.completed") {
            answers.push(event.message.content);
            if (answers.length === 2) {
              clearTimeout(timer);
              off();
              resolve(answers);
            }
          }
        });
        try {
          const startedResult = await window.pal.runs.start({
            sessionId: conversation.id,
            projectId: "default",
            selection,
            content:
              "Reply with only FIRST. Do not use tools, read files, or modify anything.",
          });
          if (!startedResult.ok) throw new Error(startedResult.error.message);
          const queuedResult = await window.pal.runs.enqueue({
            runId: startedResult.value.runId,
            sessionId: conversation.id,
            projectId: "default",
            content:
              "Reply with only SECOND. Do not use tools, read files, or modify anything.",
          });
          if (!queuedResult.ok) throw new Error(queuedResult.error.message);
        } catch (error) {
          clearTimeout(timer);
          off();
          reject(error);
        }
      });
      const processEvents = [];
      const offProcess = window.pal.runs.onEvent((event) => {
        if (
          event.sessionId === conversation.id &&
          ["tool.started", "tool.finished", "model.thinking.delta"].includes(
            event.type,
          )
        )
          processEvents.push(event);
      });
      const toolAnswer = await turn(
        "Use the terminal tool to run pwd once, then reply with the working directory. Do not modify files.",
      );
      offProcess();
      const saved = await window.pal.conversations
        .get(conversation.id)
        .then((result) => result.value);
      return {
        first,
        second,
        queued,
        toolAnswer,
        processTypes: processEvents.map((event) => event.type),
        savedToolCount: saved.messages.filter((m) => m.role === "tool").length,
        assistantCount: saved.messages.filter(
          (m) => m.role === "assistant" && !m.toolCalls?.length,
        ).length,
      };
    });
    expect(result.first).toContain("OK");
    expect(result.second).toContain("RESUMED");
    expect(result.queued[0]).toContain("FIRST");
    expect(result.queued[1]).toContain("SECOND");
    expect(result.assistantCount).toBe(5);
    expect(result.processTypes).toContain("tool.started");
    expect(result.processTypes).toContain("tool.finished");
    expect(result.savedToolCount).toBeGreaterThan(0);
    console.log(
      "Live CLI text, queued turn, tool lifecycle and assistant persistence passed.",
      result.processTypes,
    );
  }
  console.log("CLI discovery, settings persistence and chat selection passed.");
} finally {
  await app?.close();
}
