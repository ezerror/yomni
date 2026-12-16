import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect as baseExpect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import {
  nativeContributionCall,
  nativeServiceCall,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";
import { sendResponses } from "./local-responses-fixture.mjs";

const codex = process.env.YOMNI_E2E_CODEX;
if (!codex)
  throw new Error("Set YOMNI_E2E_CODEX to the installed Codex executable.");
const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = join(
  process.env.YOMNI_E2E_ARTIFACTS ?? join(host, "artifacts/desktop"),
  `model-terminal-${Date.now()}`,
);
const profile = join(artifacts, "profile");
const workspace = await mkdtemp(join(tmpdir(), "Yomni TUI workspace "));
// Keep the CLI's workspace choice scoped to a disposable fixture repository.
execFileSync("git", ["init", "--quiet", workspace], { windowsHide: true });
const codexHome = join(artifacts, "codex-home");
const processTemp = join(artifacts, "process-temp");
const configPath = join(artifacts, "config.yml");
const expect = baseExpect.configure({ timeout: 35_000 });
await Promise.all(
  [profile, workspace, codexHome, processTemp].map((path) =>
    mkdir(path, { recursive: true }),
  ),
);
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
config.profiles.default.plugins["yomni.terminal"].config = {
  gpuRendering: false,
};
await writeFile(configPath, stringify(config));

const models = ["terminal-fixture-a", "terminal-fixture-b"];
const directModel = "terminal-fixture-direct";
const key = "terminal-fixture-upstream-only";
const requests = [];
const server = createServer(async (request, response) => {
  const direct = request.url === "/v1/responses";
  if (
    (!direct && request.url !== "/v1/chat/completions") ||
    request.method !== "POST"
  ) {
    response.writeHead(404).end();
    return;
  }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  const authorized = request.headers.authorization === `Bearer ${key}`;
  const input = JSON.stringify(direct ? body.input : body.messages);
  requests.push({
    model: body.model,
    authorized,
    input,
    endpoint: request.url,
  });
  if (
    !authorized ||
    !(direct ? body.model === directModel : models.includes(body.model))
  ) {
    response.writeHead(400).end();
    return;
  }
  if (direct) {
    sendResponses(response, body.model, `local reply for ${body.model}`);
    return;
  }
  const event = (delta, finish_reason) =>
    `data: ${JSON.stringify({
      id: "terminal-fixture-reply",
      object: "chat.completion.chunk",
      created: 1234567890,
      model: body.model,
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`;
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.end(
    event(
      { role: "assistant", content: `local reply for ${body.model}` },
      null,
    ) +
      event({}, "stop") +
      "data: [DONE]\n\n",
  );
});
const proxy = createServer((_request, response) =>
  response.writeHead(403).end(),
);
proxy.on("connect", (_request, socket) =>
  socket.end("HTTP/1.1 403 Forbidden\r\n\r\n"),
);
const listen = (server) =>
  new Promise((done, fail) =>
    server
      .once("error", fail)
      .listen(0, "127.0.0.1", () => done(server.address().port)),
  );
const stopServer = (server) =>
  new Promise((done) => {
    server.close(done);
    server.closeAllConnections();
  });
const [upstreamPort, proxyPort] = await Promise.all([
  listen(server),
  listen(proxy),
]);
const proxyUrl = `http://127.0.0.1:${proxyPort}`;
let app, page;
const call = (alias, method, input) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
const launcher = () =>
  page.getByRole("dialog", { name: "Add tab", exact: true });
const strip = () => page.locator(".conversation-tabs");
const terminal = () => page.locator(".panel-main-content .xterm-rows");
const screenshot = async (name) => {
  await page.mouse.move(0, 50);
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(artifacts, `${name}.png`) });
};

async function launchTerminal(
  agent,
  model,
  prompt,
  endpoint = "/v1/chat/completions",
) {
  await strip().getByRole("button", { name: "Add tab", exact: true }).click();
  await launcher().locator("input").first().fill(agent);
  await launcher()
    .getByRole("button", { name: `Launch options for ${agent}`, exact: true })
    .click();
  const configuration = launcher().locator(".tab-launcher-configuration");
  const modelRow = configuration.locator(`[data-model-id$="/${model}"]`);
  await modelRow.click();
  await expect(modelRow).toHaveAttribute("aria-pressed", "true");
  const open = configuration.getByRole("button", {
    name: "Open terminal",
    exact: true,
  });
  await expect(open).toBeEnabled();
  await screenshot(`${model}-selected`);
  await open.click();
  await expect(terminal()).toContainText(new RegExp(agent, "i"));
  const input = page.locator(".panel-main-content .xterm-helper-textarea");
  await input.focus();
  if (agent === "Codex") {
    // Wait for the first interactive screen, including the current Codex folder prompt.
    await expect
      .poll(async () => {
        const text = await terminal().innerText();
        return (
          text.includes(model) ||
          /do you (?:want to )?trust|yes, i trust|trust this folder|trust and continue/i.test(
            text,
          )
        );
      })
      .toBe(true);
    if (
      /do you (?:want to )?trust|yes, i trust|trust this folder|trust and continue/i.test(
        await terminal().innerText(),
      )
    ) {
      await page.keyboard.press("1");
      await page.keyboard.press("Enter");
    }
  }
  await expect(terminal()).toContainText(model);
  // Codex groups rapid input as a paste. Give it time to finish before submitting.
  await page.keyboard.type(prompt, { delay: 24 });
  await page.waitForTimeout(300);
  await page.keyboard.press("Enter");
  await expect(terminal()).toContainText(`local reply for ${model}`);
  expect(requests).toContainEqual({
    model,
    authorized: true,
    input: expect.stringContaining(prompt),
    endpoint,
  });
  await screenshot(`${model}-terminal`);
  await strip()
    .getByRole("button", { name: "Close conversation tab", exact: true })
    .last()
    .click();
  await expect(terminal()).toHaveCount(0);
}

console.log(artifacts);
try {
  const plugins =
    process.env.YOMNI_E2E_PLUGINS ?? (await prepareBundledPlugins());
  const env = { ...process.env };
  for (const name of Object.keys(env))
    if (
      /^(?:openai_|anthropic_|codex_|pi_coding_agent_dir$|https?_proxy$|all_proxy$|no_proxy$|yomni_model_token$)/i.test(
        name,
      )
    )
      delete env[name];
  if (process.platform === "win32") {
    const pathName =
      Object.keys(env).find((name) => /^path$/i.test(name)) ?? "Path";
    env[pathName] = [
      join(process.env.SystemRoot, "System32"),
      process.env.SystemRoot,
    ].join(delimiter);
  }
  Object.assign(env, {
    YOMNI_TEST_DATA: profile,
    YOMNI_DATA_DIR: profile,
    YOMNI_DEFAULT_CONFIG: configPath,
    YOMNI_PLUGINS_DIR: plugins,
    YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
    ELECTRON_RENDERER_URL: "",
    CODEX_HOME: codexHome,
    HOME: profile,
    USERPROFILE: profile,
    TEMP: processTemp,
    TMP: processTemp,
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    ALL_PROXY: proxyUrl,
    NO_PROXY: "127.0.0.1,localhost,::1",
  });
  app = await electron.launch({
    args: [join(host, "tests/desktop/bootstrap.mjs")],
    cwd: workspace,
    env,
    timeout: 60_000,
  });
  page = await workbenchPage(app);
  await expect(page.locator(".composer textarea").last()).toBeEditable();
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await page.reload();
  await resizeNativeWorkbench(app, page, 1440, 900);
  await call("modelOperations", "save", {
    name: "Local terminal models",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
    apiKey: key,
    models,
    defaultModel: models[0],
    enabled: true,
  });
  await call("modelOperations", "save", {
    name: "Local Responses model",
    protocol: "openai-responses",
    baseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
    apiKey: key,
    models: [directModel],
    defaultModel: directModel,
    enabled: true,
  });
  await call("connectionOperations", "saveLaunchPreferences", {
    defaultSurface: "chat",
    defaultAgentId: null,
    approvalMode: "own",
    overrides: {
      pi: {
        executable: resolve(
          host,
          "../../node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
        ),
      },
      codex: {
        executable: codex,
        approvalMode: "ask",
        args: ["--no-alt-screen", "--no-daemon"],
        ...(process.platform === "win32"
          ? { windowsSandbox: "unelevated" }
          : {}),
      },
    },
    customAgents: [],
  });
  await call("projectOperations", "importDirectory", {
    path: workspace,
    displayName: "Terminal fixture",
  });
  const project = (await call("projects", "list")).items.find(
    ({ path }) => path === workspace,
  );
  const workflow = (method, ...args) => call("workflowWrite", method, { args });
  const conversation = await workflow("create", project.id);
  await workflow("update", conversation.id, {
    title: "Model terminal launch fixture",
  });
  await workflow("appendUiMessage", conversation.id, project.id, {
    id: crypto.randomUUID(),
    role: "assistant",
    content: "Isolated model terminal workspace",
    createdAt: new Date().toISOString(),
  });
  await page
    .locator(`[data-sidebar-session="${conversation.id}"]`)
    .filter({ visible: true })
    .last()
    .click();
  await expect(strip().getByRole("tab", { selected: true })).toHaveText(
    "Model terminal launch fixture",
  );
  await nativeServiceCall(page, "appearance", "setMode", { mode: "light" });
  await launchTerminal("Pi", models[0], "Pi local terminal request");
  await resizeNativeWorkbench(app, page, 920, 780);
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await launchTerminal("Codex", models[1], "Codex local terminal request");
  await launchTerminal(
    "Codex",
    directModel,
    "Codex direct terminal request",
    "/v1/responses",
  );
  await writeFile(
    join(artifacts, "report.json"),
    JSON.stringify(
      {
        upstream: requests.map(({ model, authorized, endpoint }) => ({
          model,
          authorized,
          endpoint,
        })),
        isolatedWindowsPath: process.platform === "win32",
      },
      null,
      2,
    ),
  );
  console.log(
    "Verified selected models in the test-installed Pi TUI and real Codex direct and compatible TUIs.",
  );
} catch (error) {
  await page
    ?.screenshot({ path: join(artifacts, "failure.png"), scale: "css" })
    .catch(() => {});
  throw error;
} finally {
  await app?.close().catch(() => {});
  await Promise.all([stopServer(server), stopServer(proxy)]);
}
