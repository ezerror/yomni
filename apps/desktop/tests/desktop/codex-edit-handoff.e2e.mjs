import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { zstdDecompressSync } from "node:zlib";
import { _electron as electron, expect as baseExpect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { nativeContributionCall, workbenchPage } from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";
import { sendResponses } from "./local-responses-fixture.mjs";
import {
  holdSaveFile,
  persistenceEvents,
  verifySaveArchive,
  readDiagnosticArchive,
  verifySavedReply,
  sameSave,
} from "./local-conversation-lock.mjs";

const codex = process.env.YOMNI_E2E_CODEX;
assert.ok(codex, "Set YOMNI_E2E_CODEX to the local Codex executable.");
const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = resolve(
  process.env.YOMNI_E2E_ARTIFACTS ?? join(host, "artifacts/desktop"),
);
await mkdir(artifacts, { recursive: true });
const output = await mkdtemp(join(artifacts, "codex-edit-"));
console.log(output);
const profile = join(output, "profile");
const workspace = await mkdtemp(join(tmpdir(), "Yomni Codex edit "));
execFileSync("git", ["init", "--quiet", workspace], { windowsHide: true });
const home = join(output, "isolated-home");
const codexHome = join(home, ".codex");
const configPath = join(output, "config.yml");
const expect = baseExpect.configure({ timeout: 18000 });
const plugins =
  process.env.YOMNI_E2E_PLUGINS ?? (await prepareBundledPlugins());
for (const dir of [
  profile,
  workspace,
  codexHome,
  join(home, "temp"),
  join(home, "AppData", "Local"),
  join(home, "AppData", "Roaming"),
])
  await mkdir(dir, { recursive: true });
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
await writeFile(configPath, stringify(config));

const fixtureKey = "test-only-yomni-local";
const zhStore = process.argv.includes("--zh-store");
const heldStore = zhStore || process.argv.includes("--held-store");
const busyState = process.argv.includes("--busy-state");
assert.ok(!busyState || !heldStore, "Lock one persistence stage at a time");
const busyStore =
  heldStore || busyState || process.argv.includes("--busy-store");
let firstFailure;
let saveRecovery;
let receiptOperation;
let terminalReadyMs;
let terminalStarted;
let terminalOutput = 0;
const first = process.argv.includes("--first");
const resumeCheck = process.argv.includes("--resume-receipt");
const lostResume = process.argv.includes("--lost-resume");
const dismissCheck = lostResume || process.argv.includes("--dismiss-resume");
assert.ok(!dismissCheck || (!first && !resumeCheck), "Dismissal requires its own interrupted turn");
const completedStage = resumeCheck ? "continued" : "edited";
const holdTerminal = process.argv.includes("--hold-terminal");
const checkTerminalStartup = holdTerminal || process.argv.includes("--check-terminal-startup");
let terminalStages = [];
const zhHandoff = process.argv.includes("--zh-handoff");
const handoffChecks = zhHandoff || process.argv.includes("--handoff-checks");
let handoffFailures = [];
assert.ok(
  !handoffChecks || (!first && !busyStore),
  "Handoff faults need a completed initial turn",
);
const newChat = process.argv.includes("--new-chat");
const delivery = process.argv
  .find((arg) => arg.startsWith("--receipt="))
  ?.slice(10);
assert.ok(!newChat || delivery, "New-chat probe requires a receipt scenario");
if (delivery) {
  assert.ok(
    !first &&
      ["delay", "lost", "reopen", "early", "deadline", "refusal", "repeat", "late", "prepare", "escape", "restore", "clear"].includes(delivery),
  );
}
const reopenBeforeEdit = process.argv.includes("--reopen-before-edit");
const pinnedEdit = process.argv.includes("--pinned-edit");
const pinnedRestart = process.argv.includes("--pinned-restart");
const draftText = process.argv.includes("--keep-draft")
  ? "Unsent follow-up 草稿"
  : "";
const stopTerminal = process.argv.includes("--stop-terminal");
const checkBars = process.argv.includes("--check-action-bars");
const refocusClose = process.argv.includes("--refocus-close");
const busy =
  refocusClose || checkBars || stopTerminal || process.argv.includes("--busy");
let terminalAborted = false;
let releaseReply;
const heldReply = new Promise((resolve) => {
  releaseReply = resolve;
});
const stages = [
  ...(first ? [] : ["anchor"]),
  "interrupt",
  completedStage,
  "terminal",
  "reopened",
];
const prompt = (stage) => stage === "continued" ? "Continue from the interrupted turn in this conversation."
  : "YOMNI_" + stage.toUpperCase() + "_TEST";
const reply = (stage) => "Local " + stage + " reply";
const deliveries = [];
let titles = 0;
const refused = [];
let interrupted = false;
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://127.0.0.1");
    if (request.method !== "POST" || !url.pathname.endsWith("/responses")) {
      response.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    const body = JSON.parse(
      (request.headers["content-encoding"] === "zstd"
        ? zstdDecompressSync(bytes)
        : bytes
      ).toString("utf8"),
    );
    const authorized = request.headers.authorization === "Bearer " + fixtureKey;
    if (!authorized) {
      refused.push("missing fixture token");
      response.writeHead(401).end();
      return;
    }
    const user = body.input
      .filter((item) => item.role === "user")
      .map((item) => JSON.stringify(item.content));
    const last = user.at(-1) ?? "";
    if (/Generate a concise, single-line task title/.test(last)) {
      titles++;
      sendResponses(
        response,
        body.model,
        "Terminal recovery",
        "title" + titles,
      );
      return;
    }
    const stage = stages.find((key) => last.includes(prompt(key)));
    const history = user.flatMap((item) =>
      stages.filter((key) => item.includes(prompt(key))),
    );
    if (!stage) {
      refused.push("unrecognized model request");
      response.writeHead(400).end();
      return;
    }
    const evidence = delivery === "deadline" ? {
      images: (last.match(/"type":"input_image"/g) ?? []).length,
      skills: (last.match(/skill=fixture\.review/g) ?? []).length,
    } : {};
    deliveries.push({ stage, history, model: body.model, ...evidence });
    console.log("local model", stage, history.join(","));
    if (stage === "interrupt") {
      response.once("close", () => {
        interrupted = true;
      });
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write(
        'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_held","status":"in_progress","output":[]}}\n\n',
      );
      return;
    }
    if (busy && stage === "terminal") {
      response.once("close", () => {
        terminalAborted = !response.writableEnded;
        releaseReply();
      });
      await heldReply;
      if (terminalAborted) return;
    }
    const respond = () =>
      sendResponses(response, body.model, reply(stage), stage);
    if (busyStore && stage === "reopened") {
      firstFailure = await holdSaveFile(
        profile,
        conversation.id,
        env,
        respond,
        { attempts: heldStore ? 3 : 1, state: busyState },
      );
      console.log(
        "save interrupted",
        firstFailure.operation,
        firstFailure.code,
        firstFailure.attempt,
      );
    } else respond();
  } catch (error) {
    if (busyStore) console.error("fixture failure", error);
    if (response.headersSent) return;
    refused.push(error.name);
    response.writeHead(400).end();
  }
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
      .listen(0, "127.0.0.1", () =>
        done("http://127.0.0.1:" + server.address().port),
      ),
  );
const stop = (server) =>
  new Promise((done) => {
    server.close(done);
    server.closeAllConnections();
  });
const [origin, block] = await Promise.all([listen(server), listen(proxy)]);
const base = origin + "/v1";
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) =>
    /^(?:SystemRoot|SystemDrive|ComSpec|windir|Path|PATHEXT|USERNAME|OS|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|ProgramFiles(?:\(x86\))?|ProgramData|CommonProgramFiles|LANG)$/i.test(
      key,
    ),
  ),
);
Object.assign(env, {
  YOMNI_TEST_DATA: profile,
  YOMNI_DATA_DIR: profile,
  YOMNI_DEFAULT_CONFIG: configPath,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
  CODEX_HOME: codexHome,
  HOME: home,
  USERPROFILE: home,
  TEMP: join(home, "temp"),
  TMP: join(home, "temp"),
  LOCALAPPDATA: join(home, "AppData", "Local"),
  APPDATA: join(home, "AppData", "Roaming"),
  YOMNI_LOCAL_FIXTURE_KEY: fixtureKey,
  OPENAI_BASE_URL: base,
  HTTP_PROXY: block,
  HTTPS_PROXY: block,
  ALL_PROXY: block,
  NO_PROXY: "127.0.0.1,localhost,::1",
});
const settings = [
  'model_provider = "fixture"',
  'cli_auth_credentials_store = "file"',
  "check_for_update_on_startup = false",
  'web_search = "disabled"',
  "[model_providers.fixture]",
  'name = "Local fixture"',
  "base_url = " + JSON.stringify(base),
  'wire_api = "responses"',
  'env_key = "YOMNI_LOCAL_FIXTURE_KEY"',
  "requires_openai_auth = false",
  "supports_websockets = false",
  "request_max_retries = 0",
  "stream_max_retries = 0",
];
await writeFile(join(codexHome, "config.toml"), settings.join("\n"));
await writeFile(
  join(codexHome, "auth.json"),
  JSON.stringify({ OPENAI_API_KEY: fixtureKey }),
);

let app, page, conversation;
let phase = "launch";
const notes = [];
const call = (alias, method, input, options) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
    options,
  );
const workflow = (method, ...args) => call("workflowWrite", method, { args });
const editor = () =>
  page.locator(".composer :is(textarea,.composer-rich-input):visible").last();
const checkDraft = async () => {
  await expect
    .poll(() =>
      editor().evaluate((element) =>
        element instanceof HTMLTextAreaElement
          ? element.value
          : element.innerText.trim(),
      ),
    )
    .toBe(draftText);
};
const button = (name) =>
  page
    .getByRole("button", { name, exact: true })
    .filter({ visible: true })
    .last();
const shot = async (name) => {
  await page.waitForTimeout(320);
  await page.screenshot({
    path: join(output, name + ".png"),
    scale: "css",
    animations: "disabled",
  });
};
const send = async (stage) => {
  phase = "send " + stage;
  await editor().fill(prompt(stage));
  await editor().press("Enter");
  await expect
    .poll(() => deliveries.filter((item) => item.stage === stage).length)
    .toBe(1);
  if (stage !== "interrupt" && !(heldStore && stage === "reopened"))
    await expect(
      page.getByText(reply(stage), { exact: true }).last(),
    ).toBeVisible();
};
async function launch(zh = false) {
  app = await electron.launch({
    args: [
      join(
        host,
        "tests/desktop",
        lostResume || ((delivery || holdTerminal || resumeCheck) && !conversation)
          ? "local-delivery-launcher.mjs"
          : "bootstrap.mjs",
      ),
      "--disable-gpu",
    ],
    cwd: workspace,
    env,
    timeout: 60000,
  });
  assert.equal(await app.evaluate(() => process.env.CODEX_HOME), codexHome);
  page = await workbenchPage(app);
  page.setDefaultTimeout(12000);
  page.on("pageerror", (err) => notes.push(err.name));
  await editor().waitFor({ state: "visible", timeout: 30000 });
  await page.evaluate(
    (zh) => localStorage.setItem("yomni.locale", zh ? "zh-CN" : "en"),
    zh,
  );
  await page.reload();
  await expect(editor()).toBeEditable();
}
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
const activate = async () => {
  const selector =
    '.app-sidebar [data-sidebar-session="' + conversation.id + '"]';
  await page.locator(selector).filter({ visible: true }).last().click();
  await expect(editor()).toBeEditable();
};
async function selectExecutable(executable) {
  const { preferences } = await call("connections", "launchCatalog");
  await call("connectionOperations", "saveLaunchPreferences", {
    ...preferences,
    defaultSurface: "chat",
    defaultAgentId: "codex",
    approvalMode: "own",
    overrides: {
      codex: {
        executable,
        approvalMode: "ask",
        args: ["--no-alt-screen", "--no-daemon"],
        ...(process.platform === "win32"
          ? { windowsSandbox: "unelevated" }
          : {}),
      },
    },
    customAgents: [],
  });
}
async function setup() {
  phase = "configure";
  await selectExecutable(codex);
  const rows = await call("connections", "list");
  const native = rows.find(
    (row) => row.adapterId === "codex" && row.launchManaged,
  );
  assert.ok(native?.models.length, "Isolated Codex must list models");
  const model =
    native.models.find((name) => name === "gpt-5.4") ?? native.models[0];
  console.log("Codex model", model);
  await call("modelOperations", "setDefault", {
    selection: { profileId: native.id, model, reasoningEffort: "none" },
  });
  const id = "yomni.terminal";
  const current = await call("pluginConfiguration", "read", { id });
  await call("pluginConfiguration", "save", {
    id,
    revision: current.revision,
    overrides: { ...current.overrides, gpuRendering: false },
  });
  await call("projectOperations", "importDirectory", {
    path: workspace,
    displayName: "Test project",
  });
  const project = (await call("projects", "list")).items.find(
    (item) => item.path === workspace,
  );
  assert.ok(project);
  if (!newChat) {
    conversation = await workflow("create", project.id);
    await workflow("update", conversation.id, {
      title: "Codex recovery fixture",
    });
  }
  await page.reload();
  if (newChat) {
    if (["prepare", "escape", "restore"].includes(delivery))
      await app.evaluate(({ app }, mode) => { app.testRunScenario = mode; }, delivery);
    // This is fixture setup. The sidebar remounts when the project list
    // settles, so activate its button in one step without relying on focus.
    const create = button("New chat in: Test project");
    await expect(create).toBeEnabled();
    await create.evaluate((button) => button.click());
    await expect(editor()).toBeEditable();
  } else await activate();
  await shot("initial");
  return model;
}

try {
  await launch();
  const selectedModel = await setup();
  if (delivery) {
    phase = "receipt " + delivery;
    const { verifyStartDelivery } = await import("./local-delivery.mjs");
    await verifyStartDelivery({
      app,
      page,
      action: delivery,
      sendNext: () => send("interrupt"),
      activate,
      editor,
      shot,
      deliveries,
      acceptSession: (id) => {
        assert.ok(id);
        if (newChat) conversation = { id };
        else assert.equal(id, conversation.id);
      },
      prompt: prompt("anchor"),
      reply: reply("anchor"),
      setPage: (next) => {
        page = next;
        page.setDefaultTimeout(12000);
        page.on("pageerror", (err) => notes.push(err.name));
      },
    });
  } else if (!first) await send("anchor");
  if (delivery !== "late") await send("interrupt");
  phase = "stop";
  await button("Stop").click();
  await expect.poll(() => interrupted).toBe(true);
  await expect(button("Stop")).not.toBeVisible();
  if (reopenBeforeEdit) {
    phase = "reopen before edit";
    await quit();
    await launch();
    await activate();
  }
  if (draftText) await editor().fill(draftText);
  await checkDraft();
  if (dismissCheck) {
    phase = "dismiss across restarts";
    const verifyHistory = async () => {
      await expect(page.locator("article.message-row.user").filter({ hasText: prompt("interrupt") }).last()).toBeVisible();
      await expect(page.getByText(reply("anchor"), { exact: true }).last()).toBeVisible();
      assert.equal(deliveries.length, 2);
    };
    await verifyHistory();
    if (lostResume) {
      // Model a shutdown between recording this manual attempt and its reply.
      // Only this test's closed profile is touched. The next launch runs the
      // real provider recovery, refusal, dismissal and re-open paths.
      await quit();
      const { DatabaseSync } = await import("node:sqlite");
      const db = new DatabaseSync(join(profile, "data/plugins/storage/yomni.runs/run-submissions.sqlite"));
      try {
        assert.equal(db.prepare("SELECT count(*) AS n FROM continuations").get().n, 1);
        assert.equal(db.prepare(`UPDATE continuations
          SET active='fixture-in-flight', active_run=run
          WHERE state='pending' AND active IS NULL`).run().changes, 1);
      } finally {
        db.close();
      }
      await launch();
      await activate();
      await verifyHistory();
      await app.evaluate(({ app }) => { app.testRunScenario = "resume"; });
      await button("Resume").click();
      await expect.poll(() => app.evaluate(({ app }) => app.testRunReceipt)).toEqual({ count: 1, phase: "refused" });
      await expect(page.getByText(/Select an available model to continue/).first()).toBeVisible();
      await verifyHistory();
      await shot("resume-retry-refused");
    }
    await call("appearance", "setMode", { mode: "light" });
    await resizeNativeWorkbench(app, page, 1360, 850);
    await button("Resume").click({ button: "right" });
    const choice = page.getByRole("menuitem", { name: "Hide this resume prompt", exact: true });
    await expect(choice).toBeVisible();
    await shot("resume-menu");
    await expect(page.getByRole("tooltip").filter({ hasText: "Resume" })).not.toBeVisible();
    await page.keyboard.press("Escape");
    await expect(choice).not.toBeVisible();
    await expect(button("Resume")).toBeEnabled();
    await quit();
    await launch(true);
    await activate();
    await call("appearance", "setMode", { mode: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await resizeNativeWorkbench(app, page, 920, 660);
    await verifyHistory();
    await button("继续").focus();
    await page.keyboard.press("Shift+F10");
    const hide = page.getByRole("menuitem", { name: "不再提示继续", exact: true });
    await expect(hide).toBeVisible();
    await shot("resume-menu-zh");
    await page.keyboard.press("Enter");
    await expect(hide).not.toBeVisible();
    if (lostResume)
      await expect(page.getByText(/之前的任务可能仍在运行/).first()).toBeVisible();
    await expect(button("发送")).toBeDisabled();
    await expect(button("继续")).not.toBeVisible();
    await verifyHistory();
    await shot("resume-hidden");
    await quit();
    await launch();
    await activate();
    await verifyHistory();
    await expect(button("Send")).toBeDisabled();
    await expect(button("Resume")).not.toBeVisible();
    await shot("resume-hidden-reopened");
    await expect(button("Resume")).not.toBeVisible();
    console.log("Resume dismissal verified through reopen");
  }
  const last = page
    .locator("article.message-row.user")
    .filter({ hasText: prompt("interrupt") })
    .last();
  await expect(last).toBeVisible();
  await shot("stopped");
  if (resumeCheck) {
    phase = "resume after a refusal and late confirmation";
    await app.evaluate(({ app }) => { app.testRunScenario = "resume"; });
    const receipt = () => app.evaluate(({ app }) => app.testRunReceipt);
    await button("Resume").click();
    await expect.poll(receipt).toEqual({ count: 1, phase: "refused" });
    await expect(page.getByText(/Select an available model to continue/).first()).toBeVisible();
    assert.equal(deliveries.length, 2);
    await shot("resume-refused");
    await button("Resume").click();
    await expect.poll(receipt).toEqual({ count: 2, phase: "held" });
    await expect(page.getByText(/Couldn’t confirm whether the turn resumed/).first()).toBeVisible({ timeout: 39000 });
    await expect(button("Resume")).not.toBeVisible();
    await shot("resume-wait");
    assert.equal(deliveries.length, 2);
    await app.evaluate(({ app }) => app.emit("test:resume-start"));
    await expect.poll(receipt, { timeout: 30000 }).toEqual({ count: 2, phase: "forwarded" });
    await expect(page.getByText(reply("continued"), { exact: true }).last()).toBeVisible({ timeout: 30000 });
    await expect(page.getByText(/Couldn’t confirm whether the turn resumed/)).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(/RemoteHostError|Test delivery closed|fixture-withdrawn-model/);
    await expect(last).toBeVisible();
    assert.equal(deliveries.length, 3);
    await shot("continued");
    await app.evaluate(({ app }) => { app.testRunScenario = undefined; });
  } else {
    phase = "edit";
    await last.hover();
    await last.getByRole("button", { name: "Edit message", exact: true }).click();
    const edit = page.locator(".message-inline-edit");
    await edit.locator("textarea").fill(prompt("edited"));
    await edit.locator(".message-inline-edit-send").click();
    await expect(
      page.getByText(reply("edited"), { exact: true }).last(),
    ).toBeVisible({ timeout: 35000 });
    await expect(last).not.toBeVisible();
    await expect(button("Stop")).not.toBeVisible();
    await shot("edited");
  }
  await checkDraft();
  if (handoffChecks) {
    const { verifyHandoffBarriers } = await import(
      "./local-handoff-faults.mjs"
    );
    const beforeEditId = await page
      .locator("article.message-row.user")
      .filter({ hasText: prompt("anchor") })
      .first()
      .getAttribute("data-message-id");
    const count = deliveries.length;
    await quit();
    handoffFailures = await verifyHandoffBarriers(
      profile,
      beforeEditId,
      selectedModel,
      async (code, notice, zhNotice, fixture) => {
        phase = "handoff " + code;
        const action = zhHandoff ? "在终端中继续" : "Continue in Terminal";
        try {
          await launch(zhHandoff);
          await activate();
          if (fixture) {
            await selectExecutable(fixture);
            await expect.poll(async () => {
              const rows = await call("connections", "list");
              return rows.find((row) => row.adapterId === "codex" && row.launchManaged)?.models;
            }).toEqual([selectedModel]);
          }
          if (zhHandoff) {
            await call("appearance", "setMode", { mode: "dark" });
            await expect(page.locator("html")).toHaveAttribute(
              "data-theme",
              "dark",
            );
            await resizeNativeWorkbench(app, page, 920, 660);
          }
          await expect(
            page.getByText(reply("edited"), { exact: true }).last(),
          ).toBeVisible();
          await button(action).click();
          await expect(
            page
              .getByText(zhHandoff ? zhNotice : notice, { exact: false })
              .first(),
          ).toBeVisible();
          await shot("handoff-" + code);
          await expect(page.locator("body")).not.toContainText(
            /RemoteHostError|TERMINAL_|plugins:host-panel-open|fixture-missing-message|another-codex-root/,
          );
          await expect(page.locator(".xterm:visible")).toHaveCount(0);
          await expect(editor()).toBeEditable();
          await expect(button(action)).toBeEnabled();
          assert.equal(deliveries.length, count);
          console.log("handoff notice verified", code);
        } catch (error) {
          await shot("handoff-" + code + "-failed").catch(() => {});
          throw error;
        } finally {
          try { if (fixture && page && app) await selectExecutable(codex); }
          finally { await quit(); }
        }
      },
    );
    await launch();
    await activate();
    await checkDraft();
  }
  phase = "continue in terminal";
  if (holdTerminal)
    await app.evaluate(({ app }) => { app.testHoldTerminal = true; });
  terminalStarted = performance.now();
  await button("Continue in Terminal").click();
  const terminal = page.locator(".xterm:visible");
  await expect(terminal).toHaveCount(1);
  const rows = terminal.locator(".xterm-rows");
  if (holdTerminal) {
    await expect.poll(() => app.evaluate(({ app }) => app.testHoldTerminal)).toBe("held");
    const notice = page.getByText(/The agent terminal is still blank/);
    await expect(notice).toBeVisible();
    await shot("terminal-stalled");
    await app.evaluate(({ app }) => app.emit("test:terminal-forward"));
    await expect.poll(() => app.evaluate(({ app }) => app.testHoldTerminal)).toBe("released");
  }
  await expect
    .poll(async () => {
      const text = await rows.innerText();
      terminalOutput = Math.max(terminalOutput, text.trim().length);
      return (
        text.includes(reply(completedStage)) ||
        /(?:trust this|yes, i trust)/i.test(text)
      );
    })
    .toBe(true);
  if (/(?:trust this|yes, i trust)/i.test(await rows.innerText())) {
    await page.keyboard.press("1");
    await page.keyboard.press("Enter");
  }
  await expect(rows).toContainText(reply(completedStage));

  terminalReadyMs = Math.round(performance.now() - terminalStarted);
  console.log("terminal history visible in", terminalReadyMs, "ms");
  await terminal
    .locator(".xterm-screen")
    .click({ button: "right", position: { x: 180, y: 82 } });
  await expect(
    page.getByRole("menuitem", { name: "Keep After Restart", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole("menuitem").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await shot("terminal");
  const input = terminal.locator(".xterm-helper-textarea");
  await input.focus();
  await page.keyboard.type(prompt("terminal"), { delay: 32 });
  await page.waitForTimeout(350);
  await page.keyboard.press("Enter");
  if (busy) {
    phase = "busy terminal";
    await expect.poll(() => deliveries.at(-1)?.stage).toBe("terminal");
    await button("Return to Chat").click();
    await expect(
      page.getByText(/The agent is still working/).first(),
    ).toBeVisible();
    await expect(terminal).toHaveCount(1);
    await shot("busy");
    const strip = page.locator(".conversation-tabs");
    await strip.getByRole("tab", { selected: true }).last().hover();
    await strip
      .getByRole("button", { name: "Close conversation tab", exact: true })
      .last()
      .click();
    if (refocusClose) {
      const window = await app.browserWindow(page);
      await window.evaluate((value) => value.hide());
      try {
        await expect
          .poll(async () => {
            const logs = join(profile, "logs");
            for (const name of await readdir(logs)) {
              if (!/^diagnostics-.*\.jsonl$/.test(name)) continue;
              const text = await readFile(join(logs, name), "utf8");
              if (text.includes('"operation":"terminal.handoff.close"'))
                return true;
            }
            return false;
          })
          .toBe(true);
        await expect
          .poll(() => window.evaluate((value) => value.isFocused()))
          .toBe(false);
        expect(await button("Stop and close").isVisible()).toBe(false);
        expect(terminalAborted).toBe(false);
      } finally {
        await window.evaluate((value) => {
          value.show();
          value.focus();
        });
        await window.dispose();
      }
    }
    await expect(button("Stop and close")).toBeVisible();
    if (stopTerminal) {
      await shot("stop-close");
      await button("Stop and close").click();
      await expect.poll(() => terminalAborted).toBe(true);
      await expect(terminal).toHaveCount(0);
      await activate();
    } else {
      await shot("cancel-close");
      await page.keyboard.press("Escape");
      await expect(button("Stop and close")).not.toBeVisible();
      await expect(terminal).toHaveCount(1);
      releaseReply();
    }
  }
  if (!stopTerminal) {
    await expect(rows).toContainText(reply("terminal"));
    await shot("terminal-reply");
    phase = "return";
    await button("Return to Chat").click();
    await expect(terminal).toHaveCount(0);
  }
  const verifyTerminal = async () => {
    await expect(
      page.getByText(prompt("terminal"), { exact: true }),
    ).toHaveCount(1);
    await expect(
      page.getByText(reply("terminal"), { exact: true }),
    ).toHaveCount(stopTerminal ? 0 : 1);
  };
  await verifyTerminal();
  await shot("returned");
  if (checkBars) {
    phase = "verify shared action bars";
    const { checkActionBars } = await import("./local-action-bar-checks.mjs");
    await checkActionBars({
      app,
      page,
      call,
      expect,
      shot,
      sessionId: conversation.id,
    });
  }
  const verifyPinnedEdit = async (zh) => {
    phase = "edit synced native input";
    const count = deliveries.length;
    const notice = page.getByRole("alert").filter({
      hasText: zh ? "原记录已保留" : "Your history is unchanged",
    });
    await page.getByText(prompt("terminal"), { exact: true }).last().hover();
    await button(zh ? "编辑消息" : "Edit message").click();
    const inline = page.locator(".message-inline-edit");
    const draft = inline.locator("textarea");
    await draft.fill(prompt("proposal"));
    await inline.locator(".message-inline-edit-send").click();
    await expect(notice).toBeVisible();
    await expect(draft).toHaveValue(prompt("proposal"));
    await expect(notice).not.toContainText(/RemoteHostError|Error:|IPC/);
    await shot(zh ? "pinned-edit-zh" : "pinned-edit");
    await draft.press("Escape");
    await expect(notice).toHaveCount(0);
    await expect(inline).toHaveCount(0);
    await checkDraft();
    await verifyTerminal();
    if (!stopTerminal) {
      phase = "regenerate synced native reply";
      await page.getByText(reply("terminal"), { exact: true }).last().hover();
      await button(zh ? "重新生成" : "Regenerate reply").click();
      await expect(notice).toBeVisible();
      await verifyTerminal();
      await shot(zh ? "pinned-reply-zh" : "pinned-reply");
    }
    assert.equal(deliveries.length, count);
  };
  if (pinnedEdit) await verifyPinnedEdit(false);
  phase = "restart";
  await quit();
  await launch(zhStore || pinnedRestart);
  await activate();
  await verifyTerminal();
  if (heldStore) {
    await call("appearance", "setMode", { mode: zhStore ? "dark" : "light" });
    await expect(page.locator("html")).toHaveAttribute(
      "data-theme",
      zhStore ? "dark" : "light",
    );
    if (zhStore) await resizeNativeWorkbench(app, page, 920, 660);
  }
  if (pinnedRestart) {
    await call("appearance", "setMode", { mode: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await resizeNativeWorkbench(app, page, 920, 660);
    await verifyPinnedEdit(true);
    await quit();
    await launch();
    await activate();
    await verifyTerminal();
  }
  await send("reopened");
  await shot("reopened");
  if (busyStore) {
    phase = "verify save retry";
    await expect.poll(() => firstFailure?.code).toBeTruthy();
    if (busyState) {
      assert.ok(["EPERM", "EBUSY", "EACCES"].includes(firstFailure.code));
      assert.equal(firstFailure.syscall, "rename");
    } else {
      assert.equal(firstFailure.code, "EBUSY");
      assert.equal(firstFailure.syscall, "open");
    }
    assert.equal(firstFailure.level, "warn");
    assert.equal(firstFailure.attempt, 1);
    assert.ok(firstFailure.trace);
    if (heldStore) {
      await expect(
        page
          .getByText(
            zhStore
              ? /保存任务所需的文件正被占用/
              : /A file needed to save the task is in use/,
          )
          .last(),
      ).toBeVisible();
      await expect(page.locator("body")).not.toContainText(
        /ConversationRecordError|Error invoking remote method|RemoteHostError/,
      );
      await expect(page.locator("body")).not.toContainText(
        zhStore
          ? /A file needed to save the task/
          : /任务状态保存失败|文件正被占用/,
      );
      await shot("storage-busy");
    } else {
      await expect
        .poll(async () => {
          const events = (await persistenceEvents(profile, true)).filter(
            (event) => sameSave(event, firstFailure),
          );
          const completed = events.find(
            (event) => event.operation === "run.completed",
          );
          if (!completed) return false;
          saveRecovery = events.find(
            (event) =>
              event.operation === firstFailure.operation + ".recovered",
          );
          // A final commit may supersede the last streaming draft. It never
          // substitutes for a missing retry receipt on an authoritative write.
          if (!saveRecovery && firstFailure.operation === "run.save.draft")
            saveRecovery = completed;
          return saveRecovery?.level === "info";
        })
        .toBe(true);
      if (saveRecovery.operation !== "run.completed") {
        assert.ok(saveRecovery.attempt >= 2);
        if (firstFailure.operation !== "run.save.draft")
          assert.ok(saveRecovery.attempt <= 3);
      }
    }
    assert.doesNotMatch(
      JSON.stringify(await persistenceEvents(profile)),
      /YOMNI_REOPENED_TEST|Local reopened reply|test-only-yomni-local|\.jsonl/,
    );
    await quit();
    await launch();
    await activate();
    await verifyTerminal();
    for (const text of [prompt("reopened"), reply("reopened")])
      await expect(page.getByText(text, { exact: true })).toHaveCount(1);
    await shot("after-retry");
    phase = "export save diagnostics";
    await verifySavedReply(profile, conversation.id, reply("reopened"));
    await verifySaveArchive(app, page, output, firstFailure, saveRecovery);
  }
  const checkReceipt = ["early", "deadline", "refusal", "lost", "repeat", "late", "prepare", "restore", "clear"].includes(delivery);
  if ((checkTerminalStartup || checkReceipt || busy || handoffChecks || resumeCheck) && !busyStore) {
    phase = "delivery and terminal archive";
    const { zip, report } = await readDiagnosticArchive(app, page, output);
    if (checkTerminalStartup) {
      const stages = report.timeline.filter((event) => /^terminal\.(?:pty|panel|view)\./.test(event.operation));
      terminalStages = stages.map((e) => e.operation);
      console.log("terminal stages", terminalStages.join(" "));
      for (const stage of [
        "terminal.pty.started", "terminal.pty.output", "terminal.panel.attached",
        "terminal.panel.output", "terminal.panel.parsed",
        ...(holdTerminal ? ["terminal.view.wait.attach", "terminal.view.recovered"] : ["terminal.view.visible"]),
      ]) {
        const events = stages.filter((e) => e.operation === stage);
        assert.equal(events.length, 1, "Expected one " + stage);
        assert.equal(events[0].level, stage.includes(".wait.") ? "warn" : "info");
        assert.ok(Number.isFinite(events[0].durationMs), "Missing timing for " + stage);
        assert.ok(events[0].trace, "Missing trace for " + stage);
        assert.equal(events[0].trace, stages[0].trace, "Mixed session traces");
      }
      assert.equal(stages.filter((e) => e.operation.includes(".wait.")).length, Number(holdTerminal));
    }
    if (checkBars) {
      assert.equal(
        report.timeline.filter(
          (event) =>
            event.operation === "renderer.resize" ||
            event.reason === "resize-observer-loop",
        ).length,
        0,
      );
    }
    if (handoffChecks) {
      const { assertBarrierEvents } = await import(
        "./local-handoff-faults.mjs"
      );
      assertBarrierEvents(report, handoffFailures);
    }
    if (busy) {
      const blocked = report.timeline.filter(
        (event) =>
          event.source === "yomni.app-conversations" &&
          event.code === "TERMINAL_BUSY",
      );
      assert.deepEqual(
        blocked.map((e) => e.operation),
        ["terminal.handoff.return", "terminal.handoff.close"],
      );
      assert.ok(
        blocked.every(
          (e) => e.level === "warn" && e.trace && e.trace === blocked[0].trace,
        ),
      );
      console.log(
        "terminal ZIP verified",
        blocked.map((e) => e.operation).join(" "),
      );
    }
    if (resumeCheck) {
      const events = report.timeline.filter(event => event.operation.startsWith("conversation.resume."));
      for (const stage of ["refused", "timeout", "late"])
        assert.equal(events.filter(event => event.operation === "conversation.resume." + stage).length, 1, stage);
      assert.ok(events[0].trace && events.every(event => event.trace === events[0].trace));
      console.log("continuation ZIP verified", events.map(event => event.operation).join(" "));
    }
    if (checkReceipt) {
      const operation = {
        clear: "conversation.start.clear",
        prepare: "conversation.start.prepare.timeout",
        restore: "conversation.start.restore",
        repeat: "conversation.start.unconfirmed",
        deadline: "conversation.start.receipt.timeout",
        refusal: "conversation.start.refused",
      }[delivery] ?? "conversation.start.receipt.recovered";
      const receipts = report.timeline.filter(
        (event) =>
          event.source === "yomni.app-conversations" &&
          event.operation === operation,
      );
      assert.equal(receipts.length, delivery === "refusal" ? 2 : 1);
      if (delivery === "refusal") {
        const waits = report.timeline.filter(e => e.operation === "conversation.start.receipt.timeout");
        assert.equal(waits.length, 1);
        assert.ok(waits[0].trace && receipts.every(e => e.trace === waits[0].trace));
      } else if (delivery === "deadline") {
        assert.equal(receipts[0].level, "warn");
        assert.ok(receipts[0].trace);
        const recovered = report.timeline.filter(e => e.operation === "conversation.start.receipt.late");
        assert.equal(recovered.length, 1);
        assert.equal(recovered[0].trace, receipts[0].trace);
      } else if (delivery === "prepare") assert.equal(receipts[0].level, "warn");
      else if (delivery === "restore" || delivery === "clear") assert.equal(receipts[0].level, "error");
      else assert.ok(receipts[0].trace);
      assert.doesNotMatch(JSON.stringify(report.timeline), /Unsent draft|Synthetic draft failure/);
      receiptOperation = operation;
      console.log("receipt ZIP verified", receiptOperation);
    }
    const text = (
      await Promise.all(
        Object.values(zip.files).map((file) => file.async("string")),
      )
    ).join("\n");
    assert.doesNotMatch(
      text,
      /Test delivery closed|A preflight refusal|fixture-withdrawn-model|another-codex-root|fixture-missing-message|YOMNI_\w+_TEST|Local \w+ reply|test-only-yomni-local|Yomni Codex edit /i,
    );
  }
  assert.deepEqual(refused, []);
  assert.deepEqual(notes, []);
  assert.equal(terminalAborted, stopTerminal);
  assert.deepEqual(
    deliveries.map((row) => row.stage),
    stages,
  );
  for (const [index, entry] of deliveries.entries()) {
    assert.deepEqual(
      entry.history,
      stages
        .slice(0, index + 1)
        .filter((s) => resumeCheck || s !== "interrupt" || entry.stage === "interrupt"),
    );
  }
  await quit();
  const sessions = (
    await readdir(join(codexHome, "sessions"), { recursive: true })
  ).filter((name) => /\.jsonl$/.test(name));
  // A reverted turn can split the same native thread across rollout segments.
  const events = [];
  const threads = new Set();
  for (const file of sessions) {
    const rows = (await readFile(join(codexHome, "sessions", file), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(rows[0].type, "session_meta");
    assert.ok(rows[0].payload.id);
    threads.add(rows[0].payload.id);
    events.push(
      ...rows
        .filter((row) => row.type === "event_msg")
        .map((row) => row.payload),
    );
  }
  assert.equal(threads.size, 1);
  assert.deepEqual(
    events.filter((e) => e.type === "turn_aborted").map((e) => e.reason),
    stopTerminal ? ["interrupted", "interrupted"] : ["interrupted"],
  );
  assert.equal(
    events.filter((e) => e.type === "task_complete").length,
    stages.length - (stopTerminal ? 2 : 1),
  );
  console.log(
    "native recovery",
    threads.size,
    "thread,",
    sessions.length,
    "rollout segments",
  );
  phase = "passed";
} catch (error) {
  process.exitCode = 1;
  console.error("failure", phase, error);
  if (page && !page.isClosed()) {
    await shot("failure").catch(() => {});
    await writeFile(
      join(output, "ui.txt"),
      await page
        .locator("body")
        .innerText()
        .catch(() => ""),
    );
    await writeFile(
      join(output, "controls.txt"),
      await page
        .getByRole("button")
        .evaluateAll((items) =>
          items
            .map((i) => i.getAttribute("aria-label") || i.innerText)
            .join("\n"),
        )
        .catch(() => ""),
    );
  }
} finally {
  await quit().catch(() => app?.close().catch(() => {}));
  await Promise.all([stop(server), stop(proxy)]);
  const report = {
    phase,
    first,
    newChat,
    dismissCheck,
    ...(lostResume && { lostResume }),
    resumeCheck,
    checkBars,
    reopenBeforeEdit,
    delivery,
    receiptOperation,
    handoffFailures,
    zhHandoff,
    terminalReadyMs,
    terminalOutput,
    ...(checkTerminalStartup ? { terminalStages } : {}),
    pinnedEdit,
    pinnedRestart,
    keepDraft: Boolean(draftText),
    busy,
    refocusClose,
    stopTerminal,
    busyStore,
    busyState,
    heldStore,
    zhStore,
    firstFailure,
    saveRecovery,
    terminalAborted,
    deliveries,
    titles,
    interrupted,
    refused,
    notes,
  };
  await writeFile(join(output, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
}
