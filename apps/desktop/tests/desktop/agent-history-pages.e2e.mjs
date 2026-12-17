import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect as baseExpect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { nativeContributionCall, workbenchPage } from "./native-services.mjs";
import { localTerminalEnvironment } from "./local-terminal-environment.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";
import { localHistoryChart } from "./local-history-chart.mjs";

const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = resolve(
  process.env.YOMNI_E2E_ARTIFACTS ?? join(host, "artifacts/desktop"),
);
await mkdir(artifacts, { recursive: true });
const output = await mkdtemp(join(artifacts, "agent-history-"));
console.log(output);
const profile = join(output, "profile");
const workspace = join(output, "Test project");
const sibling = join(output, "Other branch");
const configPath = join(output, "config.yml");
const expect = baseExpect.configure({ timeout: 18000 });
const plugins =
  process.env.YOMNI_E2E_PLUGINS ?? (await prepareBundledPlugins());
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
await writeFile(configPath, stringify(config));

const env = await localTerminalEnvironment({
  output,
  profile,
  plugins,
  configPath,
});
// A disposable repository with one empty commit, independent of the developer checkout.
const git = (...args) => execFileSync("git", ["-C", workspace, ...args], {
  windowsHide: true,
  env: { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(output, "empty.gitconfig"), GIT_TERMINAL_PROMPT: "0" },
});
await mkdir(workspace);
git("init", "--quiet", "-b", "main");
git("-c", "user.name=History Fixture", "-c", "user.email=history@example.invalid",
  "commit", "--quiet", "--allow-empty", "-m", "Empty fixture");
git("worktree", "add", "--quiet", "-b", "review-history", sibling);
const codexHome = env.CODEX_HOME;
const sessions = join(codexHome, "sessions");
await mkdir(sessions, { recursive: true });
const first =
  "1: 一段较长的原始提问\n" +
  "简体中文与 emoji 👋 ".repeat(35000) +
  "\nEND OF PROMPT";
const item = (i) =>
  i +
  ": Check that each change can be reviewed independently.\n" +
  "x".repeat(250 * 1024);
const messages = [first, ...Array.from({ length: 19 }, (_, i) => item(i + 2))];
async function writeTranscript(id, rows, parent, cwd = workspace) {
  const meta = {
    id,
    cwd,
    thread_source: parent ? "subagent" : "user",
  };
  if (parent)
    meta.source = { subagent: { thread_spawn: { parent_thread_id: parent } } };
  const values = [
    { type: "session_meta", payload: meta },
    ...rows.map((message, i) => ({
      type: "event_msg",
      payload: { type: i % 2 ? "agent_message" : "user_message", message },
    })),
  ];
  await writeFile(
    join(sessions, id + ".jsonl"),
    values.map((row) => JSON.stringify(row)).join("\n") + "\n",
  );
}
await writeTranscript("history-main", messages);
await writeTranscript("history-sibling", ["Other worktree prompt"], undefined, sibling);
await writeTranscript(
  "history-child",
  Array.from({ length: 10 }, (_, i) => "Subtask " + (i + 1)),
  "history-main",
);
await writeTranscript("history-short", [
  "Short question",
  "An answer",
  "Another question",
  "Another answer",
]);
await writeFile(
  join(codexHome, "session_index.jsonl"),
  [
    { id: "history-main", thread_name: "Release readiness" },
    { id: "history-sibling", thread_name: "Sibling worktree" },
    { id: "history-child", thread_name: "Test coverage" },
    { id: "history-short", thread_name: "Small transcript" },
  ]
    .map((item) => JSON.stringify(item))
    .join("\n") + "\n",
);

env.XDG_DATA_HOME = join(env.HOME, ".local", "share");
env.YOMNI_AGENT_HISTORY_HOME = env.HOME;
const dbDir = join(env.XDG_DATA_HOME, "opencode");
await mkdir(dbDir, { recursive: true });
const { DatabaseSync } = await import("node:sqlite");
const db = new DatabaseSync(join(dbDir, "opencode.db"));
db.exec(`PRAGMA journal_mode=WAL;
  CREATE TABLE session_v2(id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_created INTEGER,
    time_updated INTEGER, parent_id TEXT, time_archived INTEGER, model TEXT);
  CREATE TABLE session_message(id TEXT PRIMARY KEY, session_id TEXT, seq INTEGER, type TEXT, data TEXT,
    time_created INTEGER, time_updated INTEGER);`);
db.prepare("INSERT INTO session_v2 VALUES ('live', ?, 'Live OpenCode selection', 1700000000000, 1700000000010, NULL, NULL, NULL)").run(workspace);
const insert = db.prepare("INSERT INTO session_message VALUES (?, 'live', ?, 'user', ?, ?, ?)");
const append = (n) => insert.run("m-" + n, n, JSON.stringify({ text: "message " + n }), n, n);
append(1);

let app, page, conversation, panel;
const notes = [];
const call = (alias, method, input) =>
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

const activate = async () => {
  const selector =
    '.app-sidebar [data-sidebar-session="' + conversation.id + '"]';
  await page.locator(selector).filter({ visible: true }).last().click();
  await expect(editor()).toBeEditable();
};

async function quit() {
  if (!app) return;
  const old = app;
  const child = old.process();
  await old.evaluate(({ app }) => {
    setTimeout(() => app.quit(), 0);
  });
  await expect.poll(() => child.exitCode).not.toBeNull();
  app = undefined;
}

const shot = async (name) => {
  await page.waitForTimeout(350);
  await page.screenshot({
    path: join(output, name + "-window.png"),
    scale: "css",
    animations: "disabled",
  });
  if (panel)
    await panel.screenshot({
      path: join(output, name + ".png"),
      scale: "css",
      animations: "disabled",
    });
};
const panelButton = (name) => panel.getByRole("button", { name, exact: true });
const pager = () => panel.locator(".history-message-pager").first();
const windowLabel = async (label) =>
  expect(pager().locator("span").last()).toHaveText(label);
const assertFits = async () =>
  expect
    .poll(() =>
      panel
        .locator(".history-scroll")
        .evaluate((el) => el.scrollWidth - el.clientWidth),
    )
    .toBeLessThanOrEqual(1);
async function openPanel(zh) {
  const right = page.locator('.panel-pane[data-region="right"]').first();
  const toggle = page
    .locator(".topbar")
    .getByRole("button", { name: /^(Toggle sidebar panel|切换侧栏)$/ });
  if ((await toggle.getAttribute("aria-pressed")) !== "true")
    await toggle.click();
  const launcher = right
    .locator(".yomni-panel-dock-launcher-item")
    .getByText(zh ? "代理会话历史" : "Agent Session History");
  if (
    !(await right
      .locator(".yomni-panel-dock-tab.is-active")
      .getByText(zh ? "代理会话历史" : "Agent Session History")
      .count())
  )
    await launcher.click();
  await expect
    .poll(async () => {
      for (const candidate of app.context().pages()) {
        if (
          await candidate
            .locator(".history")
            .isVisible()
            .catch(() => false)
        ) {
          panel = candidate;
          return true;
        }
      }
      return false;
    })
    .toBe(true);
  panel.setDefaultTimeout(10000);
  panel.on("pageerror", (err) => notes.push(err.name));
  await expect(
    panel
      .locator(".history-row-toggle")
      .filter({ hasText: "Release readiness" }),
  ).toBeVisible();
}
async function seedImageHistory() {
  const png = await localHistoryChart(page);
  const cli = join(output, "history-fixture.cjs");
  await writeFile(cli, await readFile(join(host, "../../plugins/model-cli/tests/fixtures/mock-codex.cjs")));
  const connection = await call("connectionOperations", "save", {
    name: "History fixture", adapterId: "codex", executable: cli,
    authentication: "cli", models: ["fixture"], enabled: true,
  });
  assert.equal(connection.executable, cli);
  const id = "01a17c7f-6f58-7a73-b87a-a8702ff2da77";
  const rows = [
    { type: "session_meta", payload: { id, cwd: workspace, history_mode: "paginated",
      thread_source: "user", title: "Imported picture" } },
    { type: "event_msg", payload: { type: "task_started", turn_id: "photo" } },
    { type: "event_msg", payload: { type: "item_completed", turn_id: "photo", item: {
      type: "UserMessage", id: "upload", content: [{ type: "image", image_url: "data:image/png;base64," + png }],
    } } },
    { type: "event_msg", payload: { type: "turn_aborted", turn_id: "photo", reason: "interrupted" } },
  ];
  await writeFile(join(sessions, "rollout-2026-12-01T10-11-00-" + id + ".jsonl"),
    rows.map((row, ordinal) => JSON.stringify({ ...row, ordinal })).join("\n") + "\n");
  return png;
}

async function checkImageHistory(png) {
  const row = panel.locator(".history-row").filter({ hasText: "Imported picture" });
  await row.hover();
  await row.getByRole("button", { name: /会话操作.*Imported picture/ }).click();
  const resume = panel.getByRole("menuitem", { name: "在聊天中继续", exact: true });
  await expect(resume).toBeVisible();
  await shot("image-actions");
  await resume.click();
  panel = undefined;
  const pane = page.locator('.conversation-pane[data-conversation-visible="true"]');
  const thumbnail = pane.locator('[data-message-id="codex-upload"] .attachment-thumbnail:visible');
  await expect(thumbnail).toHaveCount(1);
  await expect.poll(() => thumbnail.evaluate(el => el.naturalWidth)).toBeGreaterThan(0);
  const id = await pane.getAttribute("data-conversation-id");
  assert(id && id !== conversation.id);
  const saved = await call("workflowQuery", "get", { args: [id] });
  const user = saved.messages.find(m => m.role === "user");
  assert.equal(user.attachments.length, 1);
  assert.equal(user.attachments[0].mimeType, "image/png");
  assert.equal(saved.messages.at(-1).runInterruption.startMessageId, user.id);
  assert(!JSON.stringify(saved.messages).includes(png.slice(0, 60)));
  const folder = join(profile, "data/plugins/storage/yomni.content/attachments");
  assert.deepEqual(await readFile(join(folder, user.attachments[0].id, "data")), Buffer.from(png, "base64"));
  await shot("image-conversation");
  await thumbnail.click();
  const viewer = page.locator(".yomni-image-viewer[open]");
  await expect(viewer.locator("img:visible")).toHaveCount(1);
  await expect.poll(() => viewer.locator("img:visible").evaluate(el => el.naturalWidth)).toBe(288);
  await shot("image-preview");
  // The focused close control can open the shared tooltip. Escape then
  // dismisses that layer first, before the native image dialog.
  const tip = page.locator('[role="tooltip"]');
  if (await tip.count()) {
    await page.keyboard.press("Escape");
    await expect(tip).toHaveCount(0);
    await expect(viewer).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await page.reload();
  await editor().waitFor({ state: "visible", timeout: 30000 });
  await page.locator('.app-sidebar [data-sidebar-session="' + id + '"]:visible').last().click();
  await expect(thumbnail).toHaveCount(1);
  const reopened = await call("workflowQuery", "get", { args: [id] });
  assert.deepEqual(reopened.messages, saved.messages);
  assert.equal(reopened.run, undefined);
  await workflow("delete", id);
  await expect.poll(async () => (await readdir(folder)).includes(user.attachments[0].id)).toBe(false);
}

async function checkCopy(text) {
  const expected = createHash("sha256").update(text).digest("hex");
  await panelButton("Copy original prompt").click();
  await expect
    .poll(async () => app.evaluate(() => globalThis.historyCopy?.hash))
    .toBe(expected);
}
try {
  app = await electron.launch({
    args: ["--disable-gpu", join(host, "tests/desktop/bootstrap.mjs")],
    cwd: workspace,
    env,
    timeout: 60000,
  });
  // Exercise the real plugin action and IPC bridge, leaving the system clipboard untouched.
  const isolated = await app.evaluate(async ({ clipboard }) => {
    const { createHash } = process.getBuiltinModule("node:crypto");
    const capture = async (text) => {
      globalThis.historyCopy = {
        hash: createHash("sha256").update(text).digest("hex"),
        length: text.length,
      };
    };
    clipboard.writeText = capture;
    return clipboard.writeText === capture && process.env.CODEX_HOME;
  });
  assert.equal(isolated, codexHome);
  page = await workbenchPage(app);
  page.setDefaultTimeout(12000);
  page.on("pageerror", (err) => notes.push(err.name));
  await editor().waitFor({ state: "visible", timeout: 30000 });
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await call("appearance", "setMode", { mode: "light" });
  await call("projectOperations", "importDirectory", {
    path: workspace,
    displayName: "Test project",
  });
  const project = (await call("projects", "list")).items.find(
    (item) => item.path === workspace,
  );
  assert.ok(project);
  const imageData = await seedImageHistory();
  conversation = await workflow("create", project.id);
  await workflow("update", conversation.id, { title: "History test" });
  await page.reload();
  await activate();
  await resizeNativeWorkbench(app, page, 1360, 850);
  await openPanel(false);
  await shot("list");
  const siblingRow = panel.locator(".history-row").filter({ hasText: "Sibling worktree" });
  await expect(siblingRow).toHaveCount(0);
  await panelButton("Project").click();
  await expect(siblingRow.locator(".history-branch")).toHaveText("review-history");
  await shot("worktree");
  await panelButton("Workspace").click();
  await expect(siblingRow).toHaveCount(0);
  const live = panel.locator(".history-row-toggle").filter({ hasText: "Live OpenCode selection" });
  await live.click();
  await expect(panel.locator(".history-prompt p")).toHaveText("message 1");
  const batch = (start) => Array.from({ length: 8 }, (_, i) => "message " + (start + i));
  const visible = panel.locator(".history-messages li p");
  db.exec("BEGIN");
  for (let n = 2; n <= 2501; n++) append(n);
  db.exec("COMMIT");
  await windowLabel("2494–2501 / 2501");
  await expect(visible).toHaveText(batch(2494));
  await assertFits();
  await shot("opencode-replaced");
  await panelButton("Older messages").click();
  await windowLabel("2486–2493 / 2501");
  append(2502);
  await expect(visible).toHaveText(batch(2486));
  await panelButton("Newer messages").click();
  await windowLabel("2495–2502 / 2502");
  await expect(visible).toHaveText(batch(2495));
  append(2503);
  await windowLabel("2496–2503 / 2503");
  await expect(visible).toHaveText(batch(2496));
  await assertFits();
  await shot("opencode-latest");
  await live.click();
  const main = () =>
    panel
      .locator(".history-row-toggle")
      .filter({ hasText: "Release readiness" });
  await main().click();
  await windowLabel("19–20 / 20");
  await expect(panel.locator(".history-prompt .history-shortened")).toHaveText(
    "Preview shortened",
  );
  await expect(panelButton("Newer messages")).toBeDisabled();
  await assertFits();
  await shot("tail");
  await checkCopy(first);
  console.log("Verified original prompt", first.length);
  for (let end = 18; end >= 2; end -= 2) {
    await panelButton("Older messages").click();
    await windowLabel(end === 2 ? "2 / 20" : end - 1 + "–" + end + " / 20");
  }
  await panelButton("Older messages").click();
  await windowLabel("1 / 20");
  await expect(panelButton("Older messages")).toBeDisabled();
  await expect(
    panel.locator(".history-messages .history-shortened"),
  ).toHaveText("Preview shortened");
  await assertFits();
  await shot("oldest");
  await panelButton("Newer messages").press("Enter");
  await windowLabel("2–3 / 20");
  await panelButton("Test coverage").click();
  await expect(panel.locator(".history-message-pager").last()).toContainText(
    "3–10 / 10",
  );
  await panelButton("Older messages").last().click();
  await expect(panel.locator(".history-message-pager").last()).toContainText(
    "1–2 / 10",
  );
  await windowLabel("2–3 / 20");
  await shot("child");
  await panel
    .locator(".history-row-toggle")
    .filter({ hasText: "Small transcript" })
    .click();
  await panelButton("Show earlier").click();
  await expect(panel.locator(".history-messages li")).toHaveCount(4);
  await checkCopy("Short question");
  await panelButton("Show fewer").click();
  await expect(panel.locator(".history-messages li")).toHaveCount(3);
  await main().click();
  await windowLabel("19–20 / 20");
  await call("appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 920, 660);
  await assertFits();
  await shot("narrow");
  await panelButton("View options").click();
  await shot("menu");
  await panel.keyboard.press("Escape");
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  panel = undefined;
  await page.reload();
  await activate();
  await openPanel(true);
  if (!(await pager().count())) await main().click();
  await panelButton("较早消息").click();
  await windowLabel("17–18 / 20");
  // The initial debounced query must not collapse the just-opened detail.
  await shot("zh");
  await windowLabel("17–18 / 20");
  await expect(panel.locator(".history-prompt .history-shortened")).toHaveText(
    "预览已截短",
  );
  await assertFits();
  await checkImageHistory(imageData);
  assert.deepEqual(notes, []);
  const logs = join(profile, "logs");
  for (const file of await readdir(logs)) {
    if (!file.endsWith(".jsonl")) continue;
    const events = (await readFile(join(logs, file), "utf8")).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    assert.deepEqual(events.filter((event) => event.source === "yomni.model-cli" && event.level === "error" &&
      event.contract === "yomni.commands.invocations"), []);
  }
  const report = {
    passed: true,
    count: 20,
    openCodeLive: 2503,
    imageHistory: true,
    worktree: true,
    copy: true,
    child: true,
    locale: "zh-CN",
  };
  await writeFile(join(output, "report.json"), JSON.stringify(report) + "\n");
  console.log(JSON.stringify(report));
} catch (err) {
  await shot("failed").catch(() => {});
  console.log(
    "pages",
    app
      ?.context()
      .pages()
      .map((x) => x.url().split("?")[0]),
    notes,
  );
  if (page)
    await writeFile(
      join(output, "controls.txt"),
      await page
        .locator("button")
        .evaluateAll((els) =>
          els
            .map(
              (el) =>
                el.getAttribute("aria-label") || el.innerText.slice(0, 50),
            )
            .join("\n"),
        )
        .catch(() => ""),
    );
  throw err;
} finally {
  db.close();
  await quit().catch(() => app?.close().catch(() => {}));
}
