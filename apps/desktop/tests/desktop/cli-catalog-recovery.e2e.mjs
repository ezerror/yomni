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
  const tools = page.locator(".yomni-agent-tool-list .yomni-tool-execution-summary");
  await expect(toggle).toBeVisible();
  if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
  const group = page.locator(".yomni-agent-tool-group-toggle").first();
  await expect(group).toBeVisible();
  if (await group.getAttribute("aria-expanded") !== "true") await group.click();
  await expect(tools).toHaveCount(2);
  const read = page.locator(".cli-command-activity");
  const readToggle = read.getByRole("button", { name: /Read file src\/menu\.ts/ });
  if (await readToggle.getAttribute("aria-expanded") !== "true") await readToggle.click();
  await expect(read).toContainText("count = 8");
  const detail = page.locator('.yomni-tool-execution[data-kind="edit"]');
  const button = detail.locator(".yomni-tool-execution-summary");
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
// No command executes. Release a local approval callback while a three-part
// question is open, then let the original question settle its own request.
async function interactions(connection) {
  assert.equal(connection.executable, cli);
  await writeFile(cli, fixture
    .replace('model: "fixture"', 'model: "' + restored + '"')
    .replace('displayName: "Fixture"', 'displayName: "' + restored + '"')
    .replace('result = { thread: { id: "fixture-thread", turns: [] } };',
      'result = { thread: { id: "fixture-thread", turns: [] }, approvalPolicy: "on-request", ' +
      'approvalsReviewer: "user", sandbox: { type: "readOnly", writableRoots: ["PRIVATE_POLICY_ROOT"] } };')
    .replace("  if (input.id === 700)", `
  if (input.id === 701) {
    notify("item/agentMessage/delta", { delta:"All answers received" });
    notify("turn/completed", { turn:{ id:"fixture-turn",status:"completed" } });
    return;
  }
  if (input.method === "turn/start") {
    const wait = (name, ready) => {
      const timer = setInterval(() => {
        if (!fs.existsSync(path.join(__dirname, name))) return;
        clearInterval(timer);
        ready();
      }, 60);
    };
    const scope = { threadId:"fixture-thread",turnId:"fixture-turn" };
    send({id:input.id,result:{turn:{id:scope.turnId}}});
    send({id:701,method:"item/tool/requestUserInput",params:{...scope,itemId:"form",
      questions:["First choice?","Second choice?","Third choice?"].map((question,index) => ({
        id:"original-" + index,question,options:null,
      }))}});
    wait("approval-ready", () => {
      send({id:702,method:"item/commandExecution/requestApproval",
        params:{...scope,itemId:"console",kind:"writeStdin",approvalId:"callback",
          command:"example input", availableDecisions:["accept","decline"]}});
      wait("approval-resolved", () => {
        notify("serverRequest/resolved", { requestId:702 });
        const item = { type:"fileChange",id:"edit",changes:[],status:"completed" };
        notify("item/started", {item});
        notify("item/completed", {item});
      });
    });
    return;
  }
  if (input.id === 700)`));
  const project = (await call("projects", "list")).items.find(row => row.path === workspace);
  const { id } = await workflow("create", project.id);
  await workflow("update", id, { title: "CLI questions" });
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await page.reload();
  await editor().waitFor({ state: "visible", timeout: 30000 });
  const row = page.locator('.app-sidebar [data-sidebar-session="' + id + '"]:visible').last();
  await row.click();
  await expect(row).toHaveAttribute("aria-current", "page");
  const active = page.locator('.conversation-pane[data-conversation-visible="true"][data-conversation-id="' + id + '"]');
  await expect(active.locator(".composer")).toBeVisible();
  await expect(page.getByText(/Conversation refresh failed/)).not.toBeVisible();
  await shot("empty-selected");
  await expect(page.getByText("The menu now shows twelve entries.", { exact: true })).not.toBeVisible();
  await expect(page.locator(".composer .yomni-model-trigger").last()).toContainText(restored);
  await editor().fill("Local questions");
  await editor().press("Enter");
  const form = page.locator('.yomni-question-interaction[data-status="waiting"]:visible').last();
  const approval = page.locator(".yomni-agent-tool-approval:visible").last();
  const status = page.locator(".conversation-row").filter({ has: page.locator('[data-sidebar-session="' + id + '"]') });
  const state = value => expect(status.locator(".conversation-activity." + value)).toBeVisible();
  await expect(form).toContainText("First choice?");
  // Hovering the sidebar row replaces its status indicator with row actions.
  await form.hover();
  await state("waiting");
  await shot("questions-first");
  await writeFile(join(output, "approval-ready"), "1");
  await expect(approval).toBeVisible();
  await state("approval");
  await shot("questions-approval");
  await writeFile(join(output, "approval-resolved"), "1");
  await expect(approval).not.toBeVisible();
  await state("waiting");
  await call("appearance", "setMode", { mode:"light" });
  await resizeNativeWorkbench(app, page, 1330, 850);
  const titles = ["First choice?", "Second choice?", "Third choice?"];
  const answers = ["first", "second", "third"];
  for (let i = 0; i < titles.length; i++) {
    await expect(form).toContainText(titles[i]);
    await form.locator("textarea:visible, input[type=text]:visible, [contenteditable=true]:visible").last().fill(answers[i]);
    await shot("questions-step-" + i);
    await form.getByRole("button", { name: i === 2 ? /^(Finish|Submit answers)$/ : /^(Continue|Next)$/ }).click();
  }
  await expect(page.getByText("All answers received", { exact:true }).last()).toBeVisible();
  await expect(status.locator(".conversation-activity")).toHaveCount(0);
  const recorded = (await readFile(join(output,"catalog.jsonl"),"utf8")).trim().split("\n").map(line => JSON.parse(line));
  const result = recorded.filter(e => e.id === 701);
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].result.answers, Object.fromEntries(answers.map((answer,i) => ["original-" + i, {answers:[answer]}])));
  assert.equal(recorded.filter(e => e.id === 702 && e.result?.decision === "accept").length, 0);
  await shot("questions-answered");
  const thread = recorded.filter(e => e.method === "thread/start").at(-1);
  assert.equal(thread.params.approvalPolicy, "on-request");
  assert.equal(thread.params.approvalsReviewer, "user");
  assert.equal(thread.params.sandbox, "workspace-write");
  assert.equal(recorded.filter(e => e.method === "turn/start").length, 1);
  const policy = join(output, "policy");
  await mkdir(policy);
  const { zip, report } = await readDiagnosticArchive(app, page, policy);
  const warnings = report.timeline.filter(e => e.operation.startsWith("cli.codex.policy."));
  assert.equal(warnings.length, 1);
  const [difference] = warnings;
  assert.equal(difference.operation, "cli.codex.policy.start.ask.sandbox.workspace-write.read-only");
  assert.equal(difference.source, "yomni.model-cli");
  assert.equal(difference.level, "warn");
  assert.equal(difference.code, "CONFLICT");
  assert.match(difference.trace, /^[a-f0-9]{16}$/);
  assert(report.timeline.some(e => e.operation === "run.completed" &&
    e.trace === difference.trace && e.boot === difference.boot));
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    assert.doesNotMatch(await entry.async("string"), /PRIVATE_CLI_CANARY|PRIVATE_POLICY_ROOT|Local questions|First choice\?|NOTION_TOKEN/);
  }
  console.log("Questions, approvals and policy receipt verified");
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
  // The existing conversation keeps its own saved model until explicitly changed.
  const picker = page.locator(".composer .yomni-model-trigger").last();
  await expect(picker).toBeVisible();
  if (!(await picker.innerText()).includes(restored)) {
    await picker.click();
    const card = page.locator(".yomni-model-selector-card:visible");
    await expect(card).toBeVisible();
    await shot("catalog-picker");
    await card.getByText(restored, { exact: true }).first().click();
    if (await card.isVisible()) await page.keyboard.press("Escape");
  }
  await expect(picker).toContainText(restored);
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
    ...prefs, overrides: { ...prefs.overrides, codex: { executable: cli, approvalMode: "ask" } },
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
  await interactions(repaired);
  assert.deepEqual(errors, []);
  const report = { passed: true, projection: true, saved: true, repaired: true, diagnostic: true, policy: true, interactions: true, errors };
  await writeFile(join(output, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} catch (e) {
  await shot("failed").catch(() => {});
  if (page) await writeFile(join(output, "controls.txt"), await page.locator("button")
    .evaluateAll(els => els.map(el => el.getAttribute("aria-label") || el.innerText.slice(0, 54)).join("\n")).catch(() => ""));
  throw e;
} finally {
  await app?.close();
}
