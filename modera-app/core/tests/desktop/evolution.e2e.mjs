import { enableDefaultAgent } from "./agent-runtime.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { openApiSettings } from "./profile-flows.mjs";

const data = await mkdtemp(join(tmpdir(), "modera-evolution-desktop-"));
const artifacts = resolve(
  "artifacts/m3-conversation-evolution",
  `conversation-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
const records = [];
const revisions = [];
const greetings = [];
const tool = {
  id: "candidate_hello",
  title: "Hello",
  description: "Return the candidate greeting",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  requiredPermissions: [],
};
function sources(version) {
  return {
    "plugin.json": JSON.stringify({
      apiVersion: 1,
      id: "test.conversation",
      name: "Conversation candidate",
      version,
      main: "dist/index.cjs",
      permissions: [],
      tools: [tool],
    }),
    "src/index.ts": `export function activate() { return { tools: [{ definition: ${JSON.stringify(tool)}, execute: async () => ({ greeting: ${JSON.stringify(version)} }) }] }; }`,
  };
}
const commands = [
  () => ({ action: "prepare", sources: sources("1.0.0") }),
  () => ({ action: "preview", revisionId: revisions[0] }),
  () => ({ action: "install", revisionId: revisions[0] }),
  () => ({ action: "enable", revisionId: revisions[0] }),
  () => null,
  () => ({
    action: "prepare",
    parent: revisions[0],
    sources: sources("2.0.0"),
  }),
  () => ({ action: "preview", revisionId: revisions[1] }),
  () => ({ action: "disable", revisionId: revisions[0] }),
  () => ({ action: "replace", revisionId: revisions[1] }),
  () => ({ action: "enable", revisionId: revisions[1] }),
  () => null,
  () => ({ action: "disable", revisionId: revisions[1] }),
  () => ({ action: "replace", revisionId: revisions[0] }),
  () => ({ action: "enable", revisionId: revisions[0] }),
  () => null,
];
let step = 0;
let fixtureError;
const server = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  try {
    const input = JSON.parse(Buffer.concat(chunks).toString());
    const last = input.messages?.at(-1);
    if (last?.role === "tool") {
      const result = JSON.parse(last.content);
      records.push({ step, result });
      if (result.error) throw new Error(JSON.stringify(result));
      if (result.status === "validated" && result.pluginId)
        revisions.push(result.id);
      if (result.greeting) greetings.push(result.greeting);
      if (result.status === "failed")
        throw new Error("Preview failed: " + JSON.stringify(result));
    }
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    if (step < commands.length) {
      const command = commands[step]();
      const call = {
        index: 0,
        id: `evolution_${++step}`,
        type: "function",
        function: {
          name: command ? "plugin_revision" : "candidate_hello",
          arguments: JSON.stringify(command ?? {}),
        },
      };
      records.push({ step, call });
      response.write(
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [call] }, finish_reason: "tool_calls" }] })}\n\n`,
      );
    } else
      response.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "M3_EVOLUTION_COMPLETE：已创建、修改并回退插件。" }, finish_reason: "stop" }] })}\n\n`,
      );
    response.end("data: [DONE]\n\n");
  } catch (error) {
    fixtureError = String(error);
    response.writeHead(500);
    response.end(fixtureError);
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env,
  });
  // Known fixture code only: capture and accept the real host trust decisions.
  // This is test instrumentation, not a production auto-approval setting.
  await app.evaluate(({ dialog }) => {
    globalThis.__evolutionTrust = [];
    dialog.showMessageBox = async (options) => {
      globalThis.__evolutionTrust.push(options.message);
      return { response: 1, checkboxChecked: false };
    };
  });
  const page = await app.firstWindow();
  await enableDefaultAgent(app, page);
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable();
  await page.evaluate(async () => {
    const project = (await window.modera.projects.list()).activeId;
    const trust = await window.modera.plugins.prepareEnable(
      "modera.evolution",
      project,
      true,
    );
    await window.modera.plugins.setEnabled(
      "modera.evolution",
      project,
      true,
      trust.value.token,
    );
    window.__approveFixture = setInterval(async () => {
      for (const request of await window.modera.approvals.list())
        await window.modera.approvals
          .resolve(request.id, true, false)
          .catch(() => {});
    }, 100);
  });
  await openApiSettings(page);
  await page.getByRole("button", { name: "添加 AI 服务", exact: true }).click();
  await page
    .getByLabel("配置名称", { exact: true })
    .fill("M3 controlled fixture");
  await page
    .getByLabel("API 地址", { exact: true })
    .fill(`http://127.0.0.1:${server.address().port}/v1`);
  await page.getByLabel("API 密钥", { exact: true }).fill("fixture-only");
  await page.getByLabel("手动输入模型 ID", { exact: true }).fill("fixture");
  await page.getByRole("button", { name: "添加模型", exact: true }).click();
  await page.getByRole("button", { name: "保存配置", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText(/已安全保存/);
  await page.getByRole("button", { name: "返回对话", exact: true }).click();
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill(
      "创建一个问候插件，预览并启用；然后修改问候内容，验证升级，再回退旧版并验证。",
    );
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.locator(".message-row.assistant").last()).toContainText(
    "M3_EVOLUTION_COMPLETE",
    { timeout: 60_000 },
  );
  assert.equal(fixtureError, undefined);
  assert.deepEqual(greetings, ["1.0.0", "2.0.0", "1.0.0"]);
  const trust = await app.evaluate(() => globalThis.__evolutionTrust);
  assert.equal(trust.length, 5);
  const snapshot = await page.evaluate(async () =>
    window.modera.plugins.list((await window.modera.projects.list()).activeId),
  );
  const installed = snapshot.plugins.find(
    (item) => item.manifest.id === "test.conversation",
  );
  assert.equal(installed.revisionId, revisions[0]);
  assert.equal(installed.effectiveEnabled, true);
  await page.screenshot({ path: join(artifacts, "conversation.png") });
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      {
        passed: true,
        model: "local deterministic fixture, not real-model quality",
        data,
        records,
        greetings,
        trust,
        installed,
      },
      null,
      2,
    ),
  );
  console.log(`Conversation evolution acceptance passed: ${artifacts}`);
} catch (error) {
  await writeFile(
    join(artifacts, "failure.json"),
    JSON.stringify(
      { error: String(error.stack ?? error), fixtureError, data, records },
      null,
      2,
    ),
  );
  if (app)
    await (
      await app.firstWindow()
    )
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
  throw error;
} finally {
  await app?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
