import assert from "node:assert/strict";
import { createServer } from "node:http";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { nativeContributionCall, workbenchPage } from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = join(
  desktop,
  "artifacts/desktop",
  `harness-route-settings-${Date.now()}`,
);
const profile = join(artifacts, "profile");
await mkdir(profile, { recursive: true });
const config = parse(
  await readFile(join(desktop, "config/default.yml"), "utf8"),
);
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
const configFile = join(artifacts, "fixture.yml");
await writeFile(configFile, stringify(config));
const plugins =
  process.env.YOMNI_E2E_PLUGINS || (await prepareBundledPlugins());
const env = {
  ...process.env,
  YOMNI_DATA_DIR: profile,
  YOMNI_TEST_DATA: profile,
  YOMNI_DEFAULT_CONFIG: configFile,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
const paths = [
  process.env.YOMNI_TEST_CLAUDE_CLI,
  process.env.YOMNI_TEST_CODEX_CLI,
]
  .filter(Boolean)
  .map(dirname);
env.PATH = [...paths, process.env.PATH || process.env.Path].join(delimiter);
for (const key of Object.keys(env))
  if (
    (key.toLowerCase() === "path" && key !== "PATH") ||
    ["ELECTRON_RUN_AS_NODE", "YOMNI_CONFIG", "YOMNI_DEV_BRIDGE_DIR"].includes(
      key,
    )
  )
    delete env[key];

const requests = [];
const key = "route-settings-fixture";
const report = { artifacts, checks: [], screenshots: [], rendererErrors: [] };
const requestId = "probe-call";
let failNextResult = false;
function writeSse(res, events, chat = false) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events)
    res.write(
      `${chat ? "" : "event: " + event.type + "\n"}data: ${JSON.stringify(event)}\n\n`,
    );
  res.end(chat ? "data: [DONE]\n\n" : undefined);
}
const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (req.method !== "POST") return res.writeHead(404).end();
  const body = JSON.parse(Buffer.concat(chunks).toString());
  const anthropic = req.url === "/native/v1/messages";
  if (!anthropic && req.url !== "/v1/chat/completions")
    return res.writeHead(404).end();
  const auth = anthropic
    ? req.headers["x-api-key"] === key
    : req.headers.authorization === `Bearer ${key}`;
  if (!auth) return res.writeHead(401).end();
  const toolResult = anthropic
    ? body.messages
        .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
        .find((b) => b.type === "tool_result" && b.tool_use_id === requestId)
    : body.messages.find(
        (m) => m.role === "tool" && m.tool_call_id === requestId,
      );
  const token =
    toolResult && JSON.stringify(toolResult).match(/probe-[0-9a-f]{16}/)?.[0];
  requests.push({
    path: req.url,
    model: body.model,
    stream: body.stream,
    stage: token ? "tool-result" : "tool-call",
    auth,
  });
  if (
    !body.tools?.some(
      (tool) => (tool.function?.name ?? tool.name) === "read_probe_value",
    )
  )
    return res.writeHead(400).end();
  const value = failNextResult && token ? "incorrect" : token;
  if (token) failNextResult = false;
  if (!anthropic)
    return writeSse(
      res,
      [
        {
          choices: [
            {
              delta: token
                ? { content: value }
                : {
                    tool_calls: [
                      {
                        index: 0,
                        id: requestId,
                        type: "function",
                        function: { name: "read_probe_value", arguments: "{}" },
                      },
                    ],
                  },
            },
          ],
        },
        {
          choices: [
            { delta: {}, finish_reason: token ? "stop" : "tool_calls" },
          ],
        },
      ],
      true,
    );
  const content = token
    ? { type: "text", text: "" }
    : { type: "tool_use", id: requestId, name: "read_probe_value", input: {} };
  writeSse(res, [
    {
      type: "message_start",
      message: {
        id: "msg_test",
        model: body.model,
        type: "message",
        role: "assistant",
        content: [],
        usage: { input_tokens: 2, output_tokens: 0 },
      },
    },
    { type: "content_block_start", index: 0, content_block: content },
    {
      type: "content_block_delta",
      index: 0,
      delta: token
        ? { type: "text_delta", text: value }
        : { type: "input_json_delta", partial_json: "{}" },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: {
        stop_reason: token ? "end_turn" : "tool_use",
        stop_sequence: null,
      },
      usage: { output_tokens: 3 },
    },
    { type: "message_stop" },
  ]);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;
let app, page;
async function capture(name) {
  await page.mouse.move(0, 0);
  await page.waitForTimeout(350);
  const path = join(artifacts, name + ".png");
  await page.screenshot({ path, animations: "disabled" });
  report.screenshots.push(path);
}
async function openSettings(zh) {
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  const label = zh ? "模型" : "Models";
  const nav = page
    .locator(".settings-nav")
    .getByRole("button", { name: label, exact: true });
  const compact = page
    .locator(".yomni-settings-compact-navigation")
    .getByRole("combobox");
  await expect(compact.or(nav).filter({ visible: true })).toBeVisible();
  if (await compact.isVisible()) {
    await compact.click();
    await page.getByRole("option", { name: label, exact: true }).click();
  } else await nav.click();
  await page
    .locator(".model-overview-rows, .model-connection-list")
    .getByRole("button", { name: /Route Lab/ })
    .click();
  await page
    .locator('[data-model-id="route-model"]')
    .getByRole("button", { name: zh ? "编辑模型" : "Edit model", exact: true })
    .click();
  await page.locator(".model-harness-settings summary").click();
}
async function uiProbe(harness, zh, path, model, expected = true) {
  const count = requests.length;
  const fields = page.locator(".model-harness-settings");
  await fields
    .getByRole("button", {
      name: zh
        ? `测试 ${harness} 的工具往返`
        : `Test tool round trip for ${harness}`,
      exact: true,
    })
    .click();
  const message = expected
    ? zh
      ? `${harness} 已返回测试工具的结果`
      : `${harness} returned the test tool’s result`
    : zh
      ? `${harness} 未能正确引用工具结果`
      : `${harness} received no matching reply`;
  await expect(page.getByText(message, { exact: false })).toBeVisible({
    timeout: 45000,
  });
  assert.deepEqual(
    requests.slice(count),
    ["tool-call", "tool-result"].map((stage) => ({
      path,
      model,
      stream: true,
      stage,
      auth: true,
    })),
  );
  report.checks.push({
    harness,
    path,
    model,
    expected,
    language: zh ? "zh-CN" : "en",
  });
}
try {
  app = await electron.launch({
    args: [join(desktop, "tests/desktop/bootstrap.mjs")],
    cwd: desktop,
    env,
    timeout: 60000,
  });
  app
    .process()
    .stderr.on(
      "data",
      (data) => void appendFile(join(artifacts, "stderr.log"), data),
    );
  page = await workbenchPage(app);
  page.setDefaultTimeout(20000);
  page.on("pageerror", (e) => report.rendererErrors.push(e.message));
  const ready = () =>
    expect(page.locator(".composer textarea")).toBeVisible({ timeout: 45000 });
  await ready();
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await page.reload();
  await ready();
  await resizeNativeWorkbench(app, page, 1320, 900);
  const call = (alias, method, input = {}) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  const stored = await call("modelOperations", "save", {
    name: "Route Lab",
    apiKey: key,
    providerId: "custom",
    protocol: "openai-chat",
    baseUrl: origin + "/v1",
    models: ["route-model"],
    defaultModel: "route-model",
    enabled: true,
  });
  await call("appearance", "setMode", { mode: "light" });
  await openSettings(true);
  const fields = page.locator(".model-harness-settings");
  for (const harness of ["Yomni", "Claude Code", "Codex", "Pi"])
    await uiProbe(harness, true, "/v1/chat/completions", "route-model");
  await fields.scrollIntoViewIfNeeded();
  await capture("four-routes-zh-light");
  const codex = fields.getByRole("switch", {
    name: "Codex · 兼容模式",
    exact: true,
  });
  await codex.click();
  await expect(
    fields.getByRole("button", { name: "测试 Codex 的工具往返" }),
  ).toBeDisabled();
  const alt = fields
    .locator(".yomni-form-item")
    .filter({ has: page.getByText("Anthropic Messages", { exact: true }) });
  await alt.getByRole("button", { name: "添加直连端点" }).click();
  await fields
    .getByRole("textbox", { name: "Anthropic Messages 端点" })
    .fill(origin + "/native/v1");
  await fields.getByRole("textbox", { name: "上游模型 ID" }).fill("wire-alias");
  await uiProbe("Claude Code", true, "/native/v1/messages", "wire-alias");
  await page
    .locator(".service-model-toolbar")
    .getByRole("button", { name: "保存服务" })
    .click();
  await expect(
    page
      .locator(".service-model-toolbar")
      .getByRole("button", { name: "保存服务" }),
  ).toHaveCount(0);
  const saved = (await call("profiles", "list")).find(
    (item) => item.id === stored.id,
  );
  assert.equal(
    saved.modelConfigurations["route-model"].protocolEndpoints[
      "anthropic-messages"
    ].model,
    "wire-alias",
  );
  assert.ok(
    saved.modelConfigurations["route-model"].disabledCompatibilityHarnesses
      .length,
  );
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await page.reload();
  await ready();
  await call("appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 790, 800);
  await openSettings(false);
  await expect(
    fields.getByRole("switch", { name: "Codex · Compatibility mode" }),
  ).not.toBeChecked();
  await expect(
    fields.getByRole("button", { name: "Test tool round trip for Codex" }),
  ).toBeDisabled();
  await expect(
    fields.getByText("Claude Code · Direct", { exact: true }),
  ).toBeVisible();
  await uiProbe("Claude Code", false, "/native/v1/messages", "wire-alias");
  await capture("saved-native-route-en-dark-narrow");
  await fields
    .getByRole("switch", { name: "Codex · Compatibility mode" })
    .click();
  await page
    .locator(".service-model-toolbar")
    .getByRole("button", { name: "Save service" })
    .click();
  await expect(
    page
      .locator(".service-model-toolbar")
      .getByRole("button", { name: "Save service" }),
  ).toHaveCount(0);
  const final = (await call("profiles", "list")).find(
    (item) => item.id === stored.id,
  );
  assert.equal(
    final.modelConfigurations["route-model"].disabledCompatibilityHarnesses
      ?.length ?? 0,
    0,
  );
  if (!(await fields.isVisible()))
    await page
      .locator('[data-model-id="route-model"]')
      .getByRole("button", { name: "Edit model" })
      .click();
  if (
    !(await fields
      .getByRole("button", { name: "Test tool round trip for Codex" })
      .isVisible())
  )
    await fields.locator("summary").click();
  failNextResult = true;
  await uiProbe("Codex", false, "/v1/chat/completions", "route-model", false);
  await capture("tool-result-diagnostic-en-dark");
  assert.deepEqual(report.rendererErrors, []);
} catch (error) {
  report.failure = String(error.stack || error);
  if (page) await capture("failure").catch(() => {});
  process.exitCode = 1;
} finally {
  report.requests = requests;
  await writeFile(
    join(artifacts, "report.json"),
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
  if (app) await app.close().catch(() => app.process().kill());
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
