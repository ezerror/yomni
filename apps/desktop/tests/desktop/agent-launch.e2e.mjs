import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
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

const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const expect = baseExpect.configure({ timeout: 20_000 });
const artifacts = join(host, "artifacts/desktop", `agent-launch-${Date.now()}`);
const profile = join(artifacts, "profile");
const workspace = join(artifacts, "fixture project");
const configPath = join(artifacts, "config.yml");
const cli = join(artifacts, "terminal-fixture.cjs");
const cliLog = join(artifacts, "terminal.jsonl");
const codex = join(artifacts, "approve.cjs");
const cliHome = join(artifacts, "codex-home");
await Promise.all([
  mkdir(profile, { recursive: true }),
  mkdir(cliHome, { recursive: true }),
  mkdir(workspace, { recursive: true }),
]);
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
await writeFile(configPath, stringify(config));
await writeFile(
  cli,
  `
const fs = require('node:fs');
const log = ${JSON.stringify(cliLog)};
const record = (value) => fs.appendFileSync(log, JSON.stringify(value) + '\\n');
if (process.argv.includes('--version')) process.exit(0);
record({ launch: true, cwd: process.cwd(), args: process.argv.slice(2) });
console.log('Agent launcher fixture ready');
require('node:readline').createInterface({ input: process.stdin }).on('line', (input) => {
  record({ input });
  console.log('received ' + input);
});
`,
);
await writeFile(
  codex,
  'if (process.argv.includes("--version")) { console.log("codex-cli fixture"); process.exit(0); }\n' +
    (await readFile(
      join(host, "../../plugins/model-cli/tests/fixtures/mock-codex.cjs"),
      "utf8",
    )),
);
const plugins =
  process.env.YOMNI_E2E_PLUGINS ?? (await prepareBundledPlugins());
const env = {
  ...process.env,
  CODEX_HOME: cliHome,
  YOMNI_TEST_DATA: profile,
  YOMNI_DATA_DIR: profile,
  YOMNI_DEFAULT_CONFIG: configPath,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
for (const key of [
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "ANTHROPIC_API_KEY",
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_CONFIG",
  "YOMNI_DEV_BRIDGE_DIR",
])
  delete env[key];

let app, page;
async function start() {
  app = await electron.launch({
    args: [join(host, "tests/desktop/bootstrap.mjs")],
    cwd: host,
    env,
    timeout: 60_000,
  });
  page = await workbenchPage(app);
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (error) => console.error("Renderer:", error.message));
}
const call = (alias, method, input = {}) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
const workflow = (method, ...args) => call("workflowWrite", method, { args });
const strip = () => page.locator(".conversation-tabs");
const launcher = () =>
  page.getByRole("dialog", { name: "Add tab", exact: true });
const add = () => strip().getByRole("button", { name: "Add tab", exact: true });
const composer = () =>
  page.locator(".composer textarea").filter({ visible: true });
const screenshot = async (name) => {
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(artifacts, `${name}.png`) });
};
const logs = async (path) =>
  (
    await readFile(path, "utf8").catch((error) => {
      if (error.code === "ENOENT") return "";
      throw error;
    })
  )
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
async function openLauncher(checkFocus = true) {
  await add().click();
  const search = expect(launcher().getByRole("combobox"));
  if (checkFocus) await search.toBeFocused();
  else await search.toBeVisible();
}
async function openAgentSettings(checkFocus = true) {
  await openLauncher(checkFocus);
  await launcher()
    .getByRole("button", { name: "CLI launch settings", exact: true })
    .click();
  await expect(
    page.getByRole("group", { name: "Open agents in" }),
  ).toBeVisible();
}
async function setAppearance(mode) {
  await nativeServiceCall(page, "appearance", "setMode", { mode });
  await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
}
function item(name) {
  return page.locator(".agent-launch-list-row").filter({
    has: page.getByRole("switch", { name: `Show ${name} in the launcher` }),
  });
}
function selectedMode(name) {
  return page
    .getByRole("group", { name: "Open agents in" })
    .getByRole("button", { name, exact: true });
}

console.log(artifacts);
try {
  await start();
  await expect(composer()).toBeEditable();
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await page.reload();
  await resizeNativeWorkbench(app, page, 1440, 900);
  await setAppearance("light");
  await call("connectionOperations", "save", {
    name: "Isolated Codex fixture",
    adapterId: "codex",
    executable: codex,
    authentication: "cli",
    models: ["fixture"],
    enabled: true,
  });
  // Keep launch discovery on the same fixture as the model connection, even
  // when the machine has a system Codex installation.
  const { preferences } = await call("connections", "launchCatalog");
  await call("connectionOperations", "saveLaunchPreferences", {
    ...preferences,
    overrides: { ...preferences.overrides, codex: { executable: codex } },
  });
  await call("projectOperations", "importDirectory", {
    path: workspace,
    displayName: "Agent launch project",
  });
  const project = (await call("projects", "list")).items.find(
    ({ path }) => path === workspace,
  );
  const conversation = await workflow("create", project.id);
  await workflow("update", conversation.id, { title: "Original project chat" });
  await workflow("appendUiMessage", conversation.id, project.id, {
    id: crypto.randomUUID(),
    role: "assistant",
    content: "Original chat fixture",
    createdAt: new Date().toISOString(),
  });
  await page
    .locator(`.app-sidebar [data-sidebar-session="${conversation.id}"]`)
    .filter({ visible: true })
    .last()
    .click();
  await expect(strip().getByRole("tab", { selected: true })).toHaveText(
    "Original project chat",
  );
  await composer().fill("Keep my existing draft");
  await openAgentSettings();
  await expect(selectedMode("Chat")).toHaveAttribute("aria-pressed", "true");
  await screenshot("settings-chat-light");
  await selectedMode("Terminal").focus();
  await page.keyboard.press("Space");
  await expect(selectedMode("Terminal")).toHaveAttribute("aria-pressed", "true");
  await page
    .getByRole("button", { name: "Add CLI agent", exact: true })
    .click();
  const editor = page.getByRole("dialog").filter({
    has: page.getByRole("textbox", { name: "Executable", exact: true }),
  });
  await editor
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Fixture CLI");
  await editor
    .getByRole("textbox", { name: "Executable", exact: true })
    .fill(cli);
  await editor
    .getByRole("textbox", { name: "Terminal arguments", exact: true })
    .fill("--fixture\nvalue with spaces");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(item("Fixture CLI")).toBeVisible();
  const enabled = item("Fixture CLI").getByRole("switch");
  await enabled.click();
  await expect(enabled).not.toBeChecked();
  await enabled.click();
  await expect(enabled).toBeChecked();
  await item("Fixture CLI")
    .getByRole("button", { name: "More actions for Fixture CLI", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Set as default", exact: true })
    .click();
  await expect(item("Fixture CLI")).toContainText("Default");

  const codexMode = item("Codex CLI").getByRole("group", {
    name: "Codex CLI launch mode",
  });
  await expect(
    codexMode.getByRole("button", { name: "CLI", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await codexMode.getByRole("button", { name: "Chat", exact: true }).click();
  await page
    .getByRole("button", { name: "Configure Codex CLI", exact: true })
    .click();
  await editor
    .getByRole("combobox", { name: "Approval mode", exact: true })
    .click();
  await page.getByRole("option", { name: "Ask approval", exact: true }).click();
  if (process.platform === "win32") {
    await editor
      .getByRole("combobox", { name: "Windows sandbox", exact: true })
      .click();
    await page
      .getByRole("option", { name: "Compatibility (unelevated)", exact: true })
      .click();
  }
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await selectedMode("Terminal").focus();
  if (process.platform === "win32")
    await expect(item("Codex CLI")).toContainText(
      'windows.sandbox="unelevated"',
    );
  await screenshot("settings-light");
  await resizeNativeWorkbench(app, page, 760, 780);
  await setAppearance("dark");
  await screenshot("settings-dark-narrow");
  await page.getByRole("button", { name: "Close settings", exact: true }).click();
  await expect(page.getByRole("group", { name: "Open agents in" })).toBeHidden();

  await openLauncher();
  await launcher()
    .getByRole("option", { name: /^Fixture CLI\s+Terminal$/ })
    .click();
  await expect(strip().getByRole("tab", { selected: true })).toHaveText(
    "Fixture CLI",
  );
  await expect
    .poll(() => logs(cliLog))
    .toEqual([
      {
        launch: true,
        cwd: workspace,
        args: ["--fixture", "value with spaces"],
      },
    ]);
  await page.locator(".panel-main-content .xterm-helper-textarea").focus();
  await page.keyboard.type("interactive");
  await page.keyboard.press("Enter");
  await expect
    .poll(() => logs(cliLog))
    .toContainEqual({ input: "interactive" });
  await screenshot("terminal-dark");
  await strip()
    .getByRole("button", { name: "Close panel tab", exact: true })
    .click();
  await expect(composer()).toHaveValue("Keep my existing draft");

  await call("toolsManagement", "setApprovalMode", { mode: "full" });

  await openLauncher();
  await launcher()
    .getByRole("option", { name: /^Codex\s+Chat$/ })
    .click();
  await expect(composer()).toHaveValue("");
  await expect(
    page.locator('.approval-mode-readonly[data-mode="ask"]'),
  ).toBeVisible();
  await composer().fill("Run the local Codex fixture");
  await composer().press("Enter");
  const approval = page
    .getByRole("region", { name: "Permission request", exact: true })
    .getByRole("button", { name: "Allow once", exact: true });
  await expect(approval).toBeVisible();
  await approval.click();
  await expect(page.getByText("native answer", { exact: true })).toBeVisible();
  const wire = await logs(join(artifacts, "approve.jsonl"));
  expect(
    wire.find(({ method }) => method === "thread/start")?.params.approvalPolicy,
  ).toBe("on-request");
  await screenshot("chat-dark");

  // Restart with a live terminal and verify it is never executed as a restore effect.
  await openLauncher();
  await launcher()
    .getByRole("option", { name: /Fixture CLI/ })
    .click();
  await expect
    .poll(
      async () => (await logs(cliLog)).filter(({ launch }) => launch).length,
    )
    .toBe(2);
  await app.close();
  await start();
  await expect(add()).toBeEnabled();
  await expect(
    strip().getByRole("tab", { name: "Fixture CLI", exact: true }),
  ).toHaveCount(0);
  await openAgentSettings(false);
  await expect(selectedMode("Terminal")).toHaveAttribute("aria-pressed", "true");
  await expect(item("Fixture CLI")).toContainText("Default");
  await expect(item("Codex CLI")).toContainText("Chat");
  if (process.platform === "win32")
    await expect(item("Codex CLI")).toContainText(
      'windows.sandbox="unelevated"',
    );
  expect((await logs(cliLog)).filter(({ launch }) => launch)).toHaveLength(2);

  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await page.reload();
  await resizeNativeWorkbench(app, page, 1440, 1040);
  await setAppearance("light");
  const addChinese = strip().getByRole("button", {
    name: "添加标签页",
    exact: true,
  });
  await addChinese.click();
  await page
    .getByRole("dialog", { name: "添加标签页", exact: true })
    .getByRole("button", { name: "CLI 启动设置", exact: true })
    .click();
  await expect(
    page.getByRole("group", { name: "智能体打开方式" }),
  ).toBeVisible();
  await screenshot("settings-zh");
  console.log(
    "Verified agent settings, interactive PTY, scoped Codex chat, and restart",
  );
} catch (error) {
  if (page && !page.isClosed())
    await writeFile(
      join(artifacts, "failure.txt"),
      await page.locator("body").ariaSnapshot(),
    ).catch(() => {});
  await page
    ?.screenshot({ path: join(artifacts, "failure.png") })
    .catch(() => {});
  throw error;
} finally {
  await app?.close().catch(() => {});
}
