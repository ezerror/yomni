import assert from "node:assert/strict";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
} from "node:fs/promises";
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
import { localTerminalEnvironment } from "./local-terminal-environment.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const host = fileURLToPath(new URL("../../", import.meta.url));
const artifacts = resolve(
  process.env.YOMNI_E2E_ARTIFACTS ?? join(host, "artifacts/desktop"),
);
await mkdir(artifacts, { recursive: true });
const output = await mkdtemp(join(artifacts, "antigravity-selection-"));
console.log(output);
const profile = join(output, "profile");
const workspace = join(output, "Test project");
await mkdir(workspace);
const configPath = join(output, "config.yml");
const expect = baseExpect.configure({ timeout: 18000 });
const plugins =
  process.env.YOMNI_E2E_PLUGINS ?? (await prepareBundledPlugins());
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
config.profiles.default.plugins["yomni.memory"].enabled = false;
await writeFile(configPath, stringify(config));
const env = await localTerminalEnvironment({
  output,
  profile,
  plugins,
  configPath,
});
for (const key of Object.keys(env))
  if (key.toLowerCase() === "path") delete env[key];
env.PATH = [
  dirname(process.execPath),
  ...(process.platform === "win32"
    ? [
        join(process.env.SystemRoot, "System32"),
        join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0"),
      ]
    : ["/usr/bin", "/bin"]),
].join(delimiter);
const cli = join(output, "agy.cjs");
const separate = process.argv.includes("--separate-levels");
if (separate) await writeFile(join(output, "separate-levels"), "1");
await copyFile(new URL("local-antigravity.cjs", import.meta.url), cli);
const family = "gemini-4-neon";
const single = "gpt-oss-120b-medium";
const original = family + "-high";
const unknown = "gemini-9-ultra-high";
const notes = [];
let page, app, native, project, conversation, key, saved;
let phase = "launch";
const starts = [];
const call = (alias, method, input = {}) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
const workflow = (method, ...args) => call("workflowWrite", method, { args });
const editor = () =>
  page.locator(".composer :is(textarea,.composer-rich-input):visible").last();
const trigger = () =>
  page.locator(".composer .yomni-model-trigger:visible").last();
const card = () => page.locator(".yomni-model-selector-card:visible").last();
const shot = async (name) => {
  await page.waitForTimeout(350);
  await page.screenshot({
    path: join(output, name + ".png"),
    animations: "disabled",
    scale: "css",
  });
};
const readChoice = () =>
  page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key);
const seed = (value) =>
  page.evaluate(
    ({ key, value }) => {
      localStorage.setItem(key, JSON.stringify(value));
    },
    { key, value },
  );
const traces = async () =>
  (await readFile(join(output, "acp.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
async function launch(locale) {
  app = await electron.launch({
    args: ["--disable-gpu", join(host, "tests/desktop/bootstrap.mjs")],
    cwd: workspace,
    env,
    timeout: 60000,
  });
  starts.push(app.process().pid);
  page = await workbenchPage(app);
  page.setDefaultTimeout(15000);
  page.on("pageerror", (err) => notes.push(err.name));
  await editor().waitFor({ state: "visible", timeout: 30000 });
  await page.evaluate(
    (locale) => localStorage.setItem("yomni.locale", locale),
    locale,
  );
  await page.reload();
  await trigger().waitFor({ state: "visible" });
}
async function quit() {
  if (!app) return;
  const process = app.process();
  await app.evaluate(({ app }) => {
    setTimeout(() => app.quit(), 0);
  });
  await expect.poll(() => process.exitCode).not.toBeNull();
  app = undefined;
}
async function openConversation() {
  await page
    .locator(
      '.app-sidebar [data-sidebar-session="' + conversation.id + '"]:visible',
    )
    .last()
    .click();
  await trigger().waitFor({ state: "visible" });
}
async function configure() {
  phase = "configure";
  await call("connectionOperations", "saveLaunchPreferences", {
    defaultSurface: "chat",
    defaultAgentId: "antigravity",
    approvalMode: "own",
    overrides: { antigravity: { executable: cli, approvalMode: "ask" } },
    customAgents: [],
  });
  native = (await call("connections", "list")).find(
    (row) => row.adapterId === "antigravity" && row.launchManaged,
  );
  assert.equal(native?.executable, cli);
  assert.deepEqual(native.models, [single, family]);
  saved = { profileId: native.id, model: original, reasoningEffort: "none" };
  await call("modelOperations", "setDefault", { selection: saved });
  await call("projectOperations", "importDirectory", {
    path: workspace,
    displayName: "Local ACP",
  });
  project = (await call("projects", "list")).items.find(
    (p) => p.path === workspace,
  );
  conversation = await workflow("create", project.id);
  await workflow("update", conversation.id, { title: "Saved selection" });
  key =
    "yomni.conversation.model.v1:" +
    encodeURIComponent(project.id) +
    ":" +
    encodeURIComponent(conversation.id);
  await seed(saved);
  await page.reload();
  await openConversation();
}
async function openOptions() {
  await expect(trigger()).toContainText(family);
  await trigger().click();
  await expect(card()).toBeVisible();
  await expect(card()).toContainText(single);
  await expect(card()).not.toContainText(original);
  return card()
    .getByRole("button", { name: /reasoning|思考强度/i })
    .first();
}
async function closeOptions() {
  for (let i = 0; i < 2 && (await card().isVisible()); i++)
    await page.keyboard.press("Escape");
  await expect(card()).not.toBeVisible();
}
async function send(mark, level) {
  phase = "send-" + mark;
  // Require both the fixture path and its selected family before any input.
  const active = (await call("connections", "list")).find(
    (row) => row.id === native.id,
  );
  assert.equal(active?.executable, cli);
  assert.deepEqual(active.models, [single, family]);
  await expect(trigger()).toContainText(family);
  assert.equal((await readChoice()).profileId, native.id);
  await editor().fill(mark);
  await editor().press("Enter");
  await expect(
    page
      .getByText("Received " + mark + " on " + family + "-" + level, {
        exact: true,
      })
      .last(),
  ).toBeVisible({ timeout: 35000 });
}
try {
  await launch("en");
  await configure();
  await resizeNativeWorkbench(app, page, 1360, 850);
  phase = "restored";
  let control = await openOptions();
  await expect(control).toContainText(/high/i);
  await control.click();
  const slider = () => card().getByRole("slider");
  await expect(slider()).toHaveAttribute("aria-valuetext", /high/i);
  await shot("saved-light");
  await closeOptions();
  assert.deepEqual(await readChoice(), saved);
  await send("alpha-fixture", "high");
  await quit();
  phase = "restart";
  await launch("zh-CN");
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await openConversation();
  await resizeNativeWorkbench(app, page, 920, 660);
  control = await openOptions();
  await expect(control).toContainText(/high|高/i);
  await control.click();
  await slider().press("Home");
  await expect(slider()).toHaveAttribute("aria-valuetext", /low|低/i);
  await shot("override-dark");
  await closeOptions();
  await expect
    .poll(readChoice)
    .toMatchObject({ model: family, cliReasoning: "low" });
  await send("beta-fixture", "low");
  phase = "single";
  await seed({ ...saved, model: single });
  await page.reload();
  await openConversation();
  await expect(trigger()).toContainText(single);
  await shot("standalone");
  phase = "unknown";
  await seed({ ...saved, model: unknown });
  await page.reload();
  await openConversation();
  await expect(trigger()).toContainText(unknown);
  await trigger().click();
  await expect(card()).toContainText(unknown);
  await shot("unknown");
  await closeOptions();
  assert.equal((await readChoice()).model, unknown);
  await editor().fill("gamma-fixture");
  await expect(
    page.locator(".composer .send-button:visible").last(),
  ).toBeDisabled();
  await trigger().click();
  const row = card().getByText(single, { exact: true }).first();
  await row.click();
  await closeOptions();
  await expect(trigger()).toContainText(single);
  await expect(
    page.locator(".composer .send-button:visible").last(),
  ).toBeEnabled();
  assert.equal(
    await editor().evaluate((element) =>
      element instanceof HTMLTextAreaElement
        ? element.value
        : element.innerText.trim(),
    ),
    "gamma-fixture",
  );
  await shot("reselected");
  const deliveries = await traces();
  assert.deepEqual(
    deliveries.map(({ thread, selected, seen }) => [thread, selected, seen]),
    [
      ["local-agy-session", original, ["alpha-fixture"]],
      ["local-agy-session", family + "-low", ["beta-fixture"]],
    ],
  );
  assert.deepEqual(
    deliveries.map((d) => d.opened),
    ["session/new", "session/load"],
  );
  assert.notEqual(deliveries[0].pid, deliveries[1].pid);
  assert.deepEqual(notes, []);
  await quit();
  const result = { passed: true, separate, starts, deliveries, notes };
  await writeFile(
    join(output, "results.json"),
    JSON.stringify(result, null, 2) + "\n",
  );
  console.log(JSON.stringify(result));
} catch (error) {
  if (page) await shot("failure-" + phase).catch(() => {});
  console.error("Phase", phase);
  throw error;
} finally {
  if (app) await app.close();
}
