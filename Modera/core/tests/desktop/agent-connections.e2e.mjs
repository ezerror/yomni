import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const data = await mkdtemp(join(tmpdir(), "modera-connections-"));
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(window.modera));
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "模型", exact: true })
    .click();
  await page.getByRole("button", { name: "添加 CLI", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await page
    .getByLabel("CLI 程序路径", { exact: true })
    .fill(process.env.MODERA_CODEX_PATH || "codex");
  await page
    .getByRole("button", { name: "检测连接并获取模型", exact: true })
    .click();
  await expect(page.locator(".connection-model-option").first()).toBeVisible({
    timeout: 45000,
  });
  await page.locator(".connection-model-option input").first().check();
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const connections = await page.evaluate(() =>
    window.modera.connections.list(),
  );
  expect(connections).toHaveLength(1);
  expect(connections[0].models).toHaveLength(1);
  const profiles = await page.evaluate(() =>
    window.modera.models.listProfiles(),
  );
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
  if (process.env.MODERA_CODEX_LIVE === "1") {
    const result = await page.evaluate(async () => {
      const [profile] = await window.modera.models.listProfiles();
      const conversation = await window.modera.conversations.create("default");
      const selection = {
        profileId: profile.id,
        model: profile.models[0],
        reasoningEffort:
          profile.modelConfigurations[profile.models[0]].reasoningEfforts[0],
      };
      async function turn(content) {
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            off();
            reject(new Error("Live CLI smoke timed out"));
          }, 120000);
          const off = window.modera.runs.onEvent((event) => {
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
          window.modera.runs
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
      const saved = await window.modera.conversations.get(conversation.id);
      return {
        first,
        second,
        assistantCount: saved.messages.filter((m) => m.role === "assistant")
          .length,
      };
    });
    expect(result.first).toContain("OK");
    expect(result.second).toContain("RESUMED");
    expect(result.assistantCount).toBe(2);
    console.log("Live CLI text turn, resume and assistant persistence passed.");
  }
  console.log(
    "CLI discovery, settings persistence and chat selection passed.",
  );
} finally {
  await app?.close();
}
