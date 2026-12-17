// Exercise the ACP wire, persisted media references and cleanup with an offline CLI.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect as baseExpect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { localTerminalEnvironment } from "./local-terminal-environment.mjs";
import { nativeContributionCall, workbenchPage } from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const expect = baseExpect.configure({ timeout: 15_000 });
const host = fileURLToPath(new URL("../../", import.meta.url));
const base = process.env.YOMNI_E2E_ARTIFACTS ?? join(host, "artifacts/desktop");
await mkdir(base, { recursive: true });
const output = await mkdtemp(join(base, "acp-tool-images-"));
console.log("Artifacts", output);
const workspace = join(output, "project");
const cli = join(output, "local-acp.cjs");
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
const model = "local-acp-preview";
const storage = join(profile, "data/plugins/storage");
const folder = join(storage, "yomni.content/attachments");
let app, page;
const errors = [];
const call = (alias, method, input = {}) => nativeContributionCall(
  page, ["yomni.app-shell.workspace"], alias, method, input,
);
const workflow = (method, ...args) => call("workflowWrite", method, { args });
const read = id => call("workflowQuery", "get", { args: [id] });
const editor = () => page.locator(".composer :is(textarea,.composer-rich-input):visible").last();
const shot = async name => {
  await page.waitForTimeout(320);
  await page.screenshot({ path: join(output, name + ".png"), animations: "disabled", scale: "css" });
};

async function launch() {
  app = await electron.launch({
    args: ["--disable-gpu", join(host, "tests/desktop/bootstrap.mjs")],
    cwd: workspace, env, timeout: 60000,
  });
  page = await workbenchPage(app);
  page.on("pageerror", e => errors.push(e.name + " " + e.message));
  await editor().waitFor({ state: "visible", timeout: 30000 });
}

// A real image large enough to inspect in a tool card. Use padding to exercise
// agents that omit trailing '=' on previews but return it on completion.
async function createCli() {
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 288;
    canvas.height = 112;
    const g = canvas.getContext("2d");
    g.fillStyle = "#f1f5f9";
    g.fillRect(0, 0, 288, 112);
    g.fillStyle = "#172033";
    g.font = "600 13px sans-serif";
    g.fillText("Weekly activity", 16, 23);
    g.fillStyle = "#146960";
    for (const [i, h] of [24, 48, 32, 41, 59, 53, 29].entries())
      g.fillRect(16 + 37 * i, 96 - h, 26, h);
    for (let i = 0; i < 32; i++) {
      g.fillRect(271, 96 - i, 1, 1);
      const encoded = canvas.toDataURL().split(",")[1];
      if (encoded.endsWith("=")) return encoded;
    }
    throw new Error("Could not generate padded PNG");
  });
  await writeFile(cli, `
const emit = value => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\\n");
const sessionId = "offline-session";
const model = ${JSON.stringify(model)};
const configOptions = [{ id: "model", category: "model", type: "select", name: "Model",
  currentValue: model, options: [{ value: model, name: model }] }];
const send = update => emit({ method: "session/update", params: { sessionId, update } });
const image = data => ({ type: "content", content: { type: "image", mimeType: "IMAGE/PNG", data } });
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  let result = {};
  if (m.method === "initialize") result = { protocolVersion: 1, agentCapabilities: { loadSession: true } };
  if (m.method === "session/new" || m.method === "session/load") result = { sessionId, configOptions };
  if (m.method === "session/set_config_option") result = { configOptions };
  if (m.method === "session/prompt") {
    require("node:fs").appendFileSync(require("node:path").join(__dirname, "requests.txt"), "prompt\\n");
    const png = ${JSON.stringify(png)};
    const toolCallId = "chart";
    send({ sessionUpdate: "tool_call", toolCallId, title: "Activity chart", status: "in_progress",
      content: [image(png.replace(/=+$/, ""))] });
    send({ sessionUpdate: "tool_call_update", toolCallId, content: [image(png)] });
    send({ sessionUpdate: "tool_call_update", toolCallId, status: "completed",
      content: [{ type: "content", content: { type: "text", text: "Chart generated" } }] });
    send({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "The weekly chart is ready." } });
    result = { stopReason: "end_turn" };
  }
  emit({ id: m.id, result });
});`);
  return png;
}

async function select(id, dark) {
  await call("appearance", "setMode", { mode: dark ? "dark" : "light" });
  await resizeNativeWorkbench(app, page, dark ? 940 : 1300, dark ? 705 : 836);
  await page.evaluate(zh => localStorage.setItem("yomni.locale", zh ? "zh-CN" : "en"), dark);
  await page.reload();
  await editor().waitFor({ state: "visible", timeout: 30000 });
  await page.locator('.app-sidebar [data-sidebar-session="' + id + '"]:visible').last().click();
  await expect(page.locator('.conversation-pane[data-conversation-visible="true"][data-conversation-id="' + id + '"]')).toBeVisible();
}

async function preview(name) {
  await expect(page.getByText("The weekly chart is ready.", { exact: true }).last()).toBeVisible();
  for (const selector of [".yomni-agent-activity-toggle", ".yomni-agent-tool-group-toggle", ".yomni-tool-execution-summary"]) {
    const toggle = page.locator(selector + ":visible").first();
    await expect(toggle).toBeVisible();
    if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
  }
  const image = page.locator(".tool-image:visible");
  await expect(image).toHaveCount(1);
  await expect.poll(() => image.evaluate(el => [el.naturalWidth, el.naturalHeight])).toEqual([288, 112]);
  await image.scrollIntoViewIfNeeded();
  await shot(name);
}

try {
  await launch();
  const png = await createCli();
  const native = await call("connectionOperations", "save", {
    name: "Local ACP", adapterId: "custom-acp", executable: cli,
    authentication: "cli", models: [model], enabled: true,
  });
  assert.equal(native.executable, cli);
  assert.deepEqual(native.models, [model]);
  await call("modelOperations", "setDefault", {
    selection: { profileId: native.id, model, reasoningEffort: "none" },
  });
  await call("projectOperations", "importDirectory", { path: workspace, displayName: "Local project" });
  const project = (await call("projects", "list")).items.find(row => row.path === workspace);
  const { id } = await workflow("create", project.id);
  await workflow("update", id, { title: "Weekly activity" });
  await select(id, false);
  await expect(page.locator(".composer .yomni-model-trigger").last()).toContainText(model);
  await editor().fill("Show the weekly activity chart.");
  await editor().press("Enter");
  await expect.poll(async () => (await read(id))?.run?.status).toBe("completed");
  const history = (await read(id)).messages;
  const results = history.filter(m => m.role === "tool");
  assert.equal(results.length, 1);
  assert.equal(results[0].images, undefined);
  assert.equal(results[0].attachments?.length, 1);
  const [file] = results[0].attachments;
  assert.equal(file.mimeType, "image/png");
  assert.deepEqual(await readdir(folder), [file.id]);
  assert.deepEqual(await readFile(join(folder, file.id, "data")), Buffer.from(png, "base64"));
  assert(!JSON.stringify(history).includes(png.slice(0, 60)));
  const journal = await readFile(join(storage, "yomni.run-state/state", id + ".events.jsonl"), "utf8");
  assert(!journal.includes(png.slice(0, 60)));
  assert(journal.includes(file.id));
  await preview("preview-light");
  await app.close();
  app = undefined;
  await launch();
  await select(id, true);
  const restored = (await read(id)).messages.find(m => m.role === "tool");
  assert.deepEqual(restored.attachments, [file]);
  await preview("reopened-dark");
  assert.equal(await readFile(join(output, "requests.txt"), "utf8"), "prompt\n");
  await workflow("delete", id);
  await expect.poll(() => readdir(folder)).toEqual([]);
  assert.deepEqual(errors, []);
  const report = { passed: true, uploads: 1, prompts: 1, journal: true, reopened: true, removed: true, errors };
  await writeFile(join(output, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} catch (error) {
  await shot("failed").catch(() => {});
  if (page) await writeFile(join(output, "controls.txt"), await page.locator(".conversation-pane button:visible")
    .evaluateAll(els => els.map(el => [el.className, el.getAttribute("aria-expanded"), el.innerText.slice(0, 64)].join(" ")).join("\n")).catch(() => ""));
  throw error;
} finally {
  await app?.close();
}
