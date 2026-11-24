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

// Uses a loopback fixture. Pass --direct to exercise the standard API path.
const direct = process.argv.includes("--direct");
const runtime = direct ? "Yomni" : "Codex";
const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = join(
  host,
  "artifacts/desktop",
  (direct ? "direct-model-errors-" : "codex-compatibility-errors-") + Date.now(),
);
const profile = join(artifacts, "profile");
const model = "deepseek-flash";
const successfulReply = "The answer is 2.";
const cases = [
  { status: 402, request: "YOMNI-BALANCE 1+1", message: "模型服务提示余额不足", attempts: 1 },
  ...(!direct ? [{ status: 503, request: "YOMNI-UNAVAILABLE 1+1", message: "模型请求未能完成", attempts: 1 }] : []),
  { status: 200, request: "YOMNI-SUCCESS 1+1", message: successfulReply, attempts: 1 },
];
const requests = [];
const report = { artifacts, runtime, cases: [], pageErrors: [] };
console.log(artifacts);
await mkdir(profile, { recursive: true });
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
const configPath = join(artifacts, "config.yml");
await writeFile(configPath, stringify(config));
const server = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const messages = JSON.stringify(body.messages ?? []);
  const native = messages.includes("Use the selected third-party model endpoint");
  const matched = cases.find((item) =>
    direct
      ? !native && body.messages?.some((message) => message.role === "user" && message.content === item.request)
      : native && messages.includes(item.request),
  );
  const status = matched?.status ?? 200;
  if (matched) requests.push({ status, model: body.model, path: request.url });
  if (status !== 200) {
    response.writeHead(status, { "content-type": "application/json" }).end(
      JSON.stringify({ error: {
        message: status === 402
          ? "Insufficient Balance (request_id: fixture-request-id)"
          : "private-upstream-diagnostic",
      } }),
    );
    return;
  }
  const envelope = {
    id: "chatcmpl-compatibility-fixture",
    created: 1,
    object: "chat.completion.chunk",
    model,
  };
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const choice of [
    { delta: { role: "assistant", content: successfulReply }, finish_reason: null },
    { delta: {}, finish_reason: "stop" },
  ])
    response.write("data: " + JSON.stringify({
      ...envelope,
      choices: [{ index: 0, ...choice }],
    }) + "\n\n");
  response.end("data: [DONE]\n\n");
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let app;
let page;
try {
  const plugins = await prepareBundledPlugins();
  const env = {
    ...process.env,
    YOMNI_DATA_DIR: profile,
    YOMNI_TEST_DATA: profile,
    YOMNI_DEFAULT_CONFIG: configPath,
    YOMNI_PLUGINS_DIR: plugins,
    YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
    ELECTRON_RENDERER_URL: "",
  };
  for (const key of ["ELECTRON_RUN_AS_NODE", "YOMNI_CONFIG", "YOMNI_DEV_BRIDGE_DIR"])
    delete env[key];
  if (process.env.YOMNI_QA_CLI_BIN) {
    const pathKey = Object.keys(env).find((name) => name.toLowerCase() === "path") ?? "PATH";
    env[pathKey] = process.env.YOMNI_QA_CLI_BIN + delimiter + (env[pathKey] ?? "");
  }
  app = await electron.launch({
    args: [join(host, "tests/desktop/bootstrap.mjs")],
    cwd: host,
    env,
    timeout: 60000,
  });
  app.process().stderr.on("data", (data) =>
    void appendFile(join(artifacts, "stderr.log"), data),
  );
  page = await workbenchPage(app);
  page.on("pageerror", (err) => report.pageErrors.push(err.message));
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  const operation = (method, input) => nativeContributionCall(
    page, ["yomni.app-shell.workspace"], "modelOperations", method, input,
  );
  const api = await operation("save", {
    name: "Compatibility fixture",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    models: [model],
    defaultModel: model,
    enabled: true,
  });
  await operation("setDefault", {
    selection: { profileId: api.id, model, reasoningEffort: "none" },
  });
  await page.reload();
  const trigger = page.locator(".composer .yomni-model-trigger").last();
  const composer = page.locator(".composer textarea").last();
  await expect(composer).toBeVisible({ timeout: 45000 });
  for (const item of cases) {
    if (item.status === 503 || (direct && item.status === 402)) {
      await nativeContributionCall(
        page, ["yomni.app-shell.workspace"], "appearance", "setMode", { mode: "dark" },
      );
      await resizeNativeWorkbench(app, page, 760, 740);
    }
    const menu = page.locator(".yomni-model-selector-card");
    await trigger.click();
    await menu.getByRole("button", { name: "运行引擎", exact: true }).click();
    const engine = page.getByRole("menuitemradio", {
      name: direct ? /Yomni.*直连/ : /Codex.*兼容/,
    });
    await expect(engine).toBeVisible({ timeout: 15000 });
    await engine.click();
    await page.keyboard.press("Escape");
    await composer.fill(item.request);
    const started = performance.now();
    await composer.press("Enter");
    const answer = item.status === 200
      ? page.getByText(item.message, { exact: true }).last()
      : page.locator(".run-error").filter({ hasText: item.message }).last();
    await expect(answer).toBeVisible({ timeout: 12000 });
    const elapsedMs = Math.round(performance.now() - started);
    const seen = requests.filter((record) => record.status === item.status);
    report.cases.push({ status: item.status, elapsedMs, upstreamRequests: seen.length });
    assert.ok(seen.length >= 1 && seen.length <= item.attempts, JSON.stringify(seen));
    assert.ok(seen.every((record) => record.model === model && record.path === "/v1/chat/completions"));
    if (item.status !== 200)
      await expect(answer).not.toContainText(
        /fixture-request-id|private-upstream|127\.0\.0\.1|CODEX_REQUEST_FAILED|MODEL_REQUEST_REJECTED/,
      );
    await page.screenshot({ path: join(artifacts, `status-${item.status}.png`), animations: "disabled" });
    if (item.status !== 200)
      await page.getByRole("button", { name: "新对话", exact: true }).first().click();
  }
  assert.deepEqual(report.pageErrors, []);
} catch (error) {
  report.failure = String(error.stack || error);
  await page?.screenshot({ path: join(artifacts, "failure.png") }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  await writeFile(join(artifacts, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
