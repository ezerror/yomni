// Isolated, offline check of saved CLI models and native history projections.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect as baseExpect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { readDiagnosticArchive } from "./local-conversation-lock.mjs";
import { localTerminalEnvironment } from "./local-terminal-environment.mjs";
import { nativeContributionCall, workbenchPage } from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const expect = baseExpect.configure({ timeout: 15_000 });
const host = fileURLToPath(new URL("../../", import.meta.url));
const base = process.env.YOMNI_E2E_ARTIFACTS ?? join(host, "artifacts/desktop");
await mkdir(base, { recursive: true });
const output = await mkdtemp(join(base, "cli-catalog-recovery-"));
console.log("Artifacts", output);
const workspace = join(output, "project");
const cli = join(output, "catalog.cjs");
const profile = join(output, "profile");
const configPath = join(output, "config.yml");
await mkdir(workspace);
const plugins = process.env.YOMNI_E2E_PLUGINS ?? await prepareBundledPlugins();
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
await writeFile(configPath, stringify(config));
const env = await localTerminalEnvironment({ output, profile, plugins, configPath });
for (const k of Object.keys(env)) if (k.toLowerCase() === "path") delete env[k];
env.PATH = process.platform === "win32" ? join(env.SystemRoot || env.SYSTEMROOT || "C:\\Windows", "System32") : "/usr/bin:/bin";
const fixture = await readFile(join(host, "../../plugins/model-cli/tests/fixtures/mock-codex.cjs"), "utf8");
const program = (name) => writeFile(cli, fixture
  .replace('model: "fixture"', 'model: "' + name + '"')
  .replace('displayName: "Fixture"', 'displayName: "' + name + '"')
  .replace("  let result = {};", `
  if (input.method === "thread/start" || input.method === "thread/resume")
    return send({ id: input.id, error: { code: -32603, message: "boot failed: NOTION_TOKEN=PRIVATE_CLI_CANARY" } });
  let result = {};`));
const original = "local-saved";
const restored = "local-restored";
await program(original);
let app, page;
const errors = [];
const call = (alias, method, input = {}) => nativeContributionCall(
  page, ["yomni.app-shell.workspace"], alias, method, input,
);
const workflow = (method, ...args) => call("workflowWrite", method, { args });
const editor = () => page.locator(".composer :is(textarea,.composer-rich-input):visible").last();
const shot = async name => {
  await page.waitForTimeout(320);
  await page.screenshot({ path: join(output, name + ".png"), animations: "disabled", scale: "css" });
};
async function seed() {
  await call("projectOperations", "importDirectory", { path: workspace, displayName: "Local project" });
  const project = (await call("projects", "list")).items.find(row => row.path === workspace);
  const { id } = await workflow("create", project.id);
  const path = "src/menu.ts";
  const messages = [
    { role: "user", content: "Review the menu change" },
    { role: "assistant", content: "", toolCalls: [
      { id: "read", name: "cli.commandExecution", input: { command: "cat src/menu.ts", displayCommand: "cat src/menu.ts" },
        cliActivity: { kind: "file-read", path } },
      { id: "edit", name: "edit", input: { path } },
    ] },
    { role: "tool", toolCallId: "read", content: "export const count = 8;", outcome: "completed" },
    { role: "tool", toolCallId: "edit", content: "Edited", outcome: "completed",
      toolFileChange: { path, patch: "@@ -1 +1 @@\n-export const count = 8;\n+export const count = 12;\n" } },
    { role: "assistant", phase: "final_answer", content: "The menu now shows twelve entries." },
  ];
  for (const message of messages)
    await workflow("appendMessage", id, { ...message, id: randomUUID(), createdAt: new Date().toISOString() }, project.id);
  await workflow("update", id, { title: "Menu change" });
  return id;
}
async function openHistory(id, dark) {
  await call("appearance", "setMode", { mode: dark ? "dark" : "light" });
  await resizeNativeWorkbench(app, page, dark ? 940 : 1350, dark ? 710 : 856);
  await page.reload();
  await editor().waitFor({ state: "visible", timeout: 30000 });
  await page.locator('.app-sidebar [data-sidebar-session="' + id + '"]:visible').last().click();
  const toggle = page.locator(".yomni-agent-activity-toggle").first();
  const tools = page.locator(".yomni-tool-execution");
  await expect(toggle).toBeVisible();
  if (!await tools.first().isVisible()) await toggle.click();
  await expect(tools).toHaveCount(2);
  await expect(tools.first()).toContainText("menu.ts");
  const detail = tools.last();
  const button = detail.locator(".yomni-tool-execution-summary").first();
  if (await button.getAttribute("aria-expanded") !== "true") await button.click();
  await expect(detail).toContainText("count = 12");
  await expect(detail).toContainText("count = 8");
  await shot(dark ? "history-dark" : "history-light");
}
async function openSaved() {
  await page.keyboard.press("Control+,");
  const search = page.getByRole("searchbox", { name: "Search settings" });
  await search.fill("engines");
  await search.press("Enter");
  const codex = page.locator(".agent-launch-list-row").filter({ hasText: "Codex CLI" }).first();
  await codex.locator(".agent-launch-models").click();
  const catalog = page.locator(".model-managed-catalog");
  await expect(catalog).toContainText(original);
  await expect(catalog).toContainText("CLI not found");
  await expect(catalog).not.toContainText(output);
  await shot("catalog-dark");
  await call("appearance", "setMode", { mode: "light" });
  await resizeNativeWorkbench(app, page, 1360, 868);
  await shot("catalog-light");
  await program(restored);
  await catalog.getByRole("button", { name: "Refresh models" }).click();
  await expect(catalog).toContainText(restored);
  await expect(catalog).not.toContainText(original);
  await expect(catalog).not.toContainText("CLI not found");
  await shot("catalog-repaired");
}
async function openRefusal(id, connection) {
  // This setup can only select the locally generated program in this profile.
  assert.equal(connection.executable, cli);
  assert.deepEqual(connection.models, [restored]);
  await call("modelOperations", "setDefault", {
    selection: { profileId: connection.id, model: restored, reasoningEffort: "none" },
  });
  await page.getByRole("button", { name: "Back to workspace", exact: true }).click();
  await page.reload();
  await editor().waitFor({ state: "visible", timeout: 30_000 });
  await page.locator('.app-sidebar [data-sidebar-session="' + id + '"]:visible').last().click();
  await expect(page.locator(".composer .yomni-model-trigger").last()).toContainText(restored);
  await editor().fill("Open this local fixture");
  await editor().press("Enter");
  const notice = page.getByText(/The CLI could not open this session/);
  await expect(notice).toHaveCount(1);
  await expect(notice).toBeVisible();
  await expect(page.locator("body")).not.toContainText("PRIVATE_CLI_CANARY");
  await shot("open-refused");
  const { zip, report } = await readDiagnosticArchive(app, page, output);
  const failures = report.timeline.filter(e => e.operation === "cli.codex.open" && e.rpcCode === -32603);
  assert.equal(failures.length, 1);
  assert.equal(failures[0].code, "CLI_SESSION_OPEN_FAILED");
  assert.match(failures[0].trace, /^[a-f0-9]{16}$/);
  for (const entry of Object.values(zip.files))
    assert.doesNotMatch(await entry.async("string"), /PRIVATE_CLI_CANARY|Open this local fixture|NOTION_TOKEN/);
  await page.keyboard.press("Escape");
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await page.reload();
  await editor().waitFor({ state: "visible", timeout: 30_000 });
  await page.locator('.app-sidebar [data-sidebar-session="' + id + '"]:visible').last().click();
  await expect(page.getByText(/CLI 无法打开此会话/)).toHaveCount(1);
  await expect(page.locator("body")).not.toContainText("PRIVATE_CLI_CANARY");
  await shot("open-refused-zh");
}

try {
  app = await electron.launch({
    args: ["--disable-gpu", join(host, "tests/desktop/bootstrap.mjs")], cwd: workspace, env, timeout: 60000,
  });
  page = await workbenchPage(app);
  page.on("pageerror", e => errors.push(e.name + " " + e.message));
  await editor().waitFor({ state: "visible", timeout: 30000 });
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  const { preferences } = await call("connections", "launchCatalog");
  const set = prefs => call("connectionOperations", "saveLaunchPreferences", {
    ...prefs, overrides: { ...prefs.overrides, codex: { executable: cli } },
  });
  const saved = await set(preferences);
  const get = async () => (await call("connections", "list")).find(row => row.adapterId === "codex" && row.launchManaged);
  const connection = await get();
  assert.deepEqual(connection?.models, [original]);
  const id = await seed();
  await openHistory(id, false);
  await openHistory(id, true);
  await unlink(cli);
  await set(saved.preferences);
  assert.equal((await get())?.inspection?.launchIssue, "CLI_EXECUTABLE_MISSING");
  await openSaved();
  const repaired = await get();
  assert.equal(repaired.id, connection.id);
  assert.deepEqual(repaired.models, [restored]);
  await openRefusal(id, repaired);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, projection: true, saved: true, repaired: true, diagnostic: true, errors }));
} catch (e) {
  await shot("failed").catch(() => {});
  if (page) await writeFile(join(output, "controls.txt"), await page.locator("button")
    .evaluateAll(els => els.map(el => el.getAttribute("aria-label") || el.innerText.slice(0, 54)).join("\n")).catch(() => ""));
  throw e;
} finally {
  await app?.close();
}
