import assert from "node:assert/strict";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { localAuthFixture } from "./local-auth-fixture.mjs";
import {
  nativeContributionCall,
  prepareAccount,
  workbenchPage,
  nativeServiceCall,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const desktop = fileURLToPath(new URL("../../", import.meta.url));
const artifacts = join(
  desktop,
  "artifacts/desktop",
  "cli-launch-models-" + Date.now(),
);
const workspace = join(artifacts, "project");
const home = join(artifacts, "codex");
const profile = join(artifacts, "profile");
for (const directory of [workspace, home, profile])
  await mkdir(directory, { recursive: true });
const model = "gpt-6.2-sol";
const auth = await localAuthFixture();
const cli = join(artifacts, "codex.cjs");
const fixture = await readFile(
  join(desktop, "../../plugins/model-cli/tests/fixtures/mock-codex.cjs"),
  "utf8",
);
await writeFile(
  cli,
  fixture
    .replace('model: "fixture"', `model: "${model}"`)
    .replace('displayName: "Fixture"', `displayName: "${model}"`),
);
const claims = {
  exp: Math.floor(Date.now() / 1000) + 3600,
  "https://api.openai.com/auth": { chatgpt_account_id: "fixture" },
};
const token =
  "e30." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".test";
await writeFile(
  join(home, "auth.json"),
  JSON.stringify({ tokens: { account_id: "fixture", access_token: token } }),
);
const config = parse(
  await readFile(join(desktop, "config/default.yml"), "utf8"),
);
config.profiles.default.plugins["yomni.user-accounts"].config = auth.config;
config.profiles.default.plugins["yomni.memory"].enabled = false;
const configPath = join(artifacts, "config.yml");
await writeFile(configPath, stringify(config));
const bootstrap = join(artifacts, "bootstrap.mjs");
const flags = join(artifacts, "request.json");
// A fixed local Responses stream exercises the actual inference adapter without sending credentials or prompts online.
const item = {
  id: "msg_1",
  type: "message",
  role: "assistant",
  status: "completed",
  content: [
    { type: "output_text", text: "Yomni fixture reply", annotations: [] },
  ],
};
const response = { id: "resp_1", object: "response", model };
const events = [
  {
    type: "response.created",
    response: { ...response, status: "in_progress", output: [] },
  },
  {
    type: "response.output_item.added",
    output_index: 0,
    item: { ...item, content: [] },
  },
  {
    type: "response.output_text.delta",
    item_id: item.id,
    output_index: 0,
    content_index: 0,
    delta: item.content[0].text,
  },
  { type: "response.output_item.done", output_index: 0, item },
  {
    type: "response.completed",
    response: {
      ...response,
      status: "completed",
      output: [item],
      usage: { input_tokens: 3, output_tokens: 3, total_tokens: 6 },
    },
  },
];
const stream = events
  .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
  .join("");
await writeFile(
  bootstrap,
  `
  import { writeFileSync } from "node:fs";
  import { zstdDecompressSync, gunzipSync } from "node:zlib";
  const original = globalThis.fetch;
  const fetch = async (input, init) => {
    const request = new Request(input, init);
    if (new URL(request.url).hostname !== "chatgpt.com") return original(input, init);
    if (!request.url.endsWith("/codex/responses")) return new Response(null, { status: 404 });
    const bytes = Buffer.from(await request.arrayBuffer());
    const encoding = request.headers.get("content-encoding");
    const body = (encoding === "zstd" ? zstdDecompressSync(bytes) : encoding === "gzip" ? gunzipSync(bytes) : bytes).toString();
    if (body.includes("Give this conversation a brief")) {
      if (!body.includes("First native turn") || JSON.parse(body).tools?.length)
        throw new Error("Expected a title request containing only the first prompt and no tools");
      return new Response(${JSON.stringify(stream.replaceAll("Yomni fixture reply", "Native launch review"))},
        { headers: { "content-type": "text/event-stream" } });
    }
    writeFileSync(${JSON.stringify(flags)}, JSON.stringify({
      model: JSON.parse(body).model, history: body.includes("native answer"),
      authenticated: request.headers.get("authorization") === ${JSON.stringify("Bearer " + token)}
    }));
    await new Promise(resolve => { globalThis.releaseFixtureResponse = resolve; });
    return new Response(${JSON.stringify(stream)}, { headers: { "content-type": "text/event-stream" } });
  };
  Object.defineProperty(globalThis, "fetch", { configurable: true, get: () => fetch, set() {} });
  await import(${JSON.stringify(pathToFileURL(join(desktop, "tests/desktop/bootstrap.mjs")).href)});
`,
);
const plugins = process.env.YOMNI_TEST_BUNDLED_PLUGINS || await prepareBundledPlugins();
const env = {
  ...process.env,
  CODEX_HOME: home,
  YOMNI_TEST_DATA: profile,
  YOMNI_DATA_DIR: profile,
  YOMNI_DEFAULT_CONFIG: configPath,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_CONFIG",
  "YOMNI_DEV_BRIDGE_DIR",
])
  delete env[key];
let app, page;
try {
  app = await electron.launch({
    args: [bootstrap],
    cwd: desktop,
    env,
    timeout: 60000,
  });
  page = await workbenchPage(app);
  await prepareAccount(page, auth.credentials);
  const call = (alias, method, input = {}) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  await call("projectOperations", "importDirectory", {
    path: workspace,
    displayName: "CLI engine demo",
  });
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await page.reload();
  await resizeNativeWorkbench(app, page, 1440, 900);
  await expect(page.locator(".composer textarea").last()).toBeEditable({ timeout: 30000 });
  await page.keyboard.press("Control+,");
  const settingsSearch = page.getByRole("searchbox", { name: "Search settings" });
  await settingsSearch.fill("engines");
  await expect(page.locator(".settings-nav .yomni-animated-sidebar-item")).toHaveCount(1);
  await settingsSearch.press("Escape");
  await expect(settingsSearch).toHaveValue("");
  await settingsSearch.fill("engines");
  await settingsSearch.press("Enter");
  await expect(page.getByRole("heading", { name: "Execution engines", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Configure Codex CLI", exact: true }).click();
  const dialog = page.getByRole("dialog").filter({ has: page.getByRole("textbox", { name: "Executable", exact: true }) });
  await dialog.getByRole("textbox", { name: "Executable", exact: true }).fill(cli);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).not.toBeVisible({ timeout: 30000 });
  const rows = await call("connections", "list");
  const native = rows.find(
    (row) => row.launchManaged && row.adapterId === "codex",
  );
  assert.ok(native?.models.includes(model));
  const codexRow = page.locator(".agent-launch-list-row").filter({ hasText: "Codex CLI" }).first();
  await codexRow.locator(".agent-launch-models").click();
  const providerSearch = page.getByPlaceholder("Search providers");
  const details = page.locator(".model-connections-v2");
  await page.getByRole("button", { name: "Search and filter providers" }).click();
  await expect(details).toContainText(model);
  await providerSearch.fill("codex");
  const chat = page.getByRole("tablist", { name: "Type" }).getByRole("tab", { name: "Chat" });
  await chat.click();
  await expect(details).toContainText(model);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(artifacts, "subscription.png"), animations: "disabled" });
  await details.getByRole("button", { name: "Execution engine", exact: true }).click();
  await expect(codexRow).toHaveAttribute("aria-current", "true");
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(artifacts, "execution-engines.png"), animations: "disabled" });
  await page.getByRole("button", { name: "Back to models" }).click();
  await expect(providerSearch).toHaveValue("codex");
  await expect(chat).toHaveAttribute("aria-selected", "true");
  await expect(details).toContainText(model);
  const second = await call("connectionOperations", "save", {
    name: "Codex Work",
    adapterId: "codex",
    executable: cli,
    authentication: "isolated-cli",
    models: [model],
    enabled: true,
  });
  await details.locator(".model-engine-link").click();
  const chooser = codexRow.locator(".agent-launch-models");
  await expect(chooser).toContainText("2 connections", { timeout: 20000 });
  await chooser.getByRole("button").click();
  const work = page.getByRole("menuitem", { name: /Codex Work/ });
  await expect(work).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(artifacts, "choose-connection.png"), animations: "disabled" });
  await work.click();
  await expect(details.locator("h2").first()).toHaveText("Codex Work");
  await expect(page.getByRole("button", { name: "Search and filter providers" })).toHaveAttribute("aria-expanded", "false");
  await call("connectionOperations", "remove", { id: second.id });
  await page.getByRole("button", { name: "Back to workspace", exact: true }).click();
  await call("modelOperations", "setDefault", {
    selection: { profileId: native.id, model, reasoningEffort: "none" },
  });
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await page.reload();
  const trigger = page.locator(".composer .yomni-model-trigger").last();
  const card = page.locator(".yomni-model-selector-card");
  const editor = page.locator(".composer :is(textarea,.composer-rich-input):visible").last();
  async function engine(choice, image) {
    await trigger.click();
    const control = card.getByRole("button", { name: /^(Runtime|运行引擎)$/ });
    await control.click();
    const option = page.getByRole("menuitemradio").filter({ hasText: choice });
    await expect(option).toBeVisible();
    await page.waitForTimeout(300);
    await page.screenshot({
      path: join(artifacts, image),
      animations: "disabled",
    });
    await option.focus();
    await page.keyboard.press("Enter");
    await expect(control).toContainText(choice);
    await page.keyboard.press("Escape");
    if (await card.isVisible()) await page.keyboard.press("Escape");
  }
  async function send(prompt, reply, count = 1) {
    await editor.fill(prompt);
    await editor.press("Enter");
    await expect(page.getByText(reply, { exact: true })).toHaveCount(count, {
      timeout: 55000,
    });
  }
  await resizeNativeWorkbench(app, page, 1100, 800);
  await engine("Codex CLI", "native-engine.png");
  await send("First native turn", "native answer");
  await expect(page.locator(".app-sidebar [data-sidebar-session]:visible")
    .filter({ hasText: "Native launch review" }).first()).toBeVisible({ timeout: 15000 });
  await engine("Yomni", "switch-to-yomni.png");
  await editor.fill("Continue with Yomni");
  await editor.press("Enter");
  await expect
    .poll(() =>
      readFile(flags, "utf8").then(
        () => true,
        () => false,
      ),
    )
    .toBe(true);
  assert.deepEqual(JSON.parse(await readFile(flags, "utf8")), {
    model,
    history: true,
    authenticated: true,
  });
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 820, 760);
  await engine("Codex CLI", "switch-back.png");
  await expect(trigger).toContainText(/下一回合|Next turn/);
  await app.evaluate(() => globalThis.releaseFixtureResponse());
  await expect(
    page.getByText("Yomni fixture reply", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByText("Yomni fixture reply", { exact: true }),
  ).toBeVisible();
  await send("Continue with the original CLI", "native answer", 2);
  const log = await readFile(join(artifacts, "codex.jsonl"), "utf8");
  assert.ok(
    log.includes('"method":"thread/resume"') &&
      log.includes("Yomni fixture reply"),
  );
  console.log(
    "CLI discovery, same-model engine changes, authenticated inference, history and native resume passed",
    artifacts,
  );
} catch (error) {
  if (page)
    await writeFile(
      join(artifacts, "failure.txt"),
      await page.locator("body").innerText(),
    );
  console.error(artifacts);
  throw error;
} finally {
  if (app) await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await auth.close();
}
