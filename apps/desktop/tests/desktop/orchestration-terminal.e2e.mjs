import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { _electron, expect } from "@playwright/test";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { nativeContributionCall, workbenchPage } from "./native-services.mjs";

const desktop = fileURLToPath(new URL("../../", import.meta.url));
await mkdir(join(desktop, "artifacts/desktop"), { recursive: true });
const evidence = await mkdtemp(
  join(desktop, "artifacts/desktop/orchestration-terminal-"),
);
const profile = join(evidence, "profile");
const workspace = join(evidence, "repository");
const config = join(evidence, "defaults.yml");
const bootstrap = join(evidence, "bootstrap.mjs");
const pluginRoot =
  process.env.YOMNI_ORCHESTRATION_QA_PLUGINS ?? (await prepareBundledPlugins());
const result = { checks: [], screenshots: [], pluginRoot };
const title = "Review the isolated build";
const model = "terminal-task-fixture";
const spec = "WINDOWS-TERMINAL-PROOF: inspect the isolated checkout.";
const firstMarker = "First execution is waiting.";
const secondMarker = "The retried worker verified this checkout.";
const followupInput = "Confirm this terminal follow-up.";
const followupOutput = "The same worker received the follow-up.";
let followupRequests = 0;
let workerRequests = 0,
  app,
  page,
  board,
  taskId,
  coordinator,
  phase;
const logs = [];

const git = (...args) =>
  execFileSync("git", ["-C", workspace, ...args], {
    encoding: "utf8",
    windowsHide: true,
  }).trim();
await mkdir(workspace);
await mkdir(profile);
git("init", "--initial-branch=main");
await writeFile(join(workspace, "sample.txt"), "orchestration acceptance\n");
git("add", "sample.txt");
git(
  "-c",
  "user.name=Yomni Test",
  "-c",
  "user.email=yomni-test@example.invalid",
  "commit",
  "-m",
  "Seed the isolated test repository",
);
await writeFile(
  config,
  (await readFile(join(desktop, "config/default.yml"), "utf8")).replace(
    "yomni.user-accounts: { enabled: true }",
    "yomni.user-accounts: { enabled: false }",
  ),
);
await writeFile(
  bootstrap,
  `import { app } from "electron"; app.setPath("userData", ${JSON.stringify(profile)}); await import(${JSON.stringify(pathToFileURL(join(desktop, "out/main/index.js")).href)});`,
);

const server = createServer(async (req, res) => {
  if (req.url === "/v1/models") {
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ data: [{ id: model }] }));
    return;
  }
  if (req.url !== "/v1/chat/completions") return void res.writeHead(404).end();
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const payload = JSON.parse(Buffer.concat(chunks).toString());
  const user = JSON.stringify(
    payload.messages?.findLast((m) => m.role === "user")?.content ?? "",
  );
  const worker = user.includes(spec);
  const first = worker && ++workerRequests === 1;
  const followup = user.includes(followupInput);
  if (followup) followupRequests++;
  const text = followup
    ? followupOutput
    : worker
      ? first
        ? firstMarker
        : secondMarker
      : "Terminal coordinator ready.";
  const frame = {
    id: "terminal-fixture",
    model,
    choices: [
      {
        index: 0,
        delta: { content: text },
        finish_reason: first ? null : "stop",
      },
    ],
  };
  res
    .writeHead(200, { "content-type": "text/event-stream" })
    .write("data: " + JSON.stringify(frame) + "\n\n");
  if (!first) res.end("data: [DONE]\n\n");
});
await new Promise((resolve, reject) =>
  server.once("error", reject).listen(0, "127.0.0.1", resolve),
);
const modelBase = "http://127.0.0.1:" + server.address().port + "/v1";

async function launch() {
  const env = {
    ...process.env,
    YOMNI_DATA_DIR: profile,
    YOMNI_DEFAULT_CONFIG: config,
    YOMNI_PLUGINS_DIR: pluginRoot,
    YOMNI_TRUSTED_CORE_PLUGINS_DIR: pluginRoot,
    ELECTRON_RENDERER_URL: "",
  };
  for (const k of [
    "ELECTRON_RUN_AS_NODE",
    "YOMNI_DEV_BRIDGE_DIR",
    "YOMNI_CONFIG",
  ])
    delete env[k];
  app = await _electron.launch({
    args: [bootstrap],
    env,
    cwd: desktop,
    timeout: 60000,
  });
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on("data", (b) => logs.push(String(b)));
  page = await workbenchPage(app);
  page.setDefaultTimeout(15000);
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await page.reload();
}
const shell = (alias, method, input) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
async function openTeam() {
  const id = "yomni.terminal";
  const terminalConfig = await shell("pluginConfiguration", "read", { id });
  await shell("pluginConfiguration", "save", {
    id,
    revision: terminalConfig.revision,
    overrides: { ...terminalConfig.overrides, screenReaderMode: true },
  });
  await shell("projectOperations", "importDirectory", {
    path: workspace,
    displayName: "Terminal fixture",
  });
  const { items } = await shell("projects", "list", {});
  const project = items.find((i) => i.name === "Terminal fixture");
  await shell("projectOperations", "select", { id: project.id });
  const connection = await shell("modelOperations", "save", {
    name: "Local terminal fixture",
    protocol: "openai-chat",
    baseUrl: modelBase,
    apiKey: "fixture",
    defaultModel: model,
    models: [model],
    enabled: true,
  });
  await shell("modelOperations", "setDefault", {
    selection: { profileId: connection.id, model, reasoningEffort: "none" },
  });
  await page.reload();
  await page
    .getByRole("button", { name: "Choose an assistant or team", exact: true })
    .first()
    .click();
  await page.getByText("研发团队", { exact: true }).last().click();
  const composer = page.locator(".composer textarea:visible").first();
  await composer.fill("Prepare the worktree terminal acceptance session.");
  await composer.press("Enter");
  await expect(
    page.getByText("Terminal coordinator ready.", { exact: false }).last(),
  ).toBeVisible({ timeout: 60000 });
}
const findBoard = () =>
  app
    .context()
    .pages()
    .find(
      (p) =>
        p.url().startsWith("yomni-plugin-ui:") &&
        p.url().includes("orchestration.html"),
    );
const call = (name, input = {}) =>
  board.evaluate(
    ({ name, input }) =>
      globalThis.yomniPlugin.command.execute(
        "yomni.agents.orchestration." + name,
        input,
      ),
    { name, input },
  );
async function openBoard() {
  const entry = page
    .getByRole("button", { name: /^(Orchestration|任务编排)$/ })
    .first();
  if (coordinator && !(await entry.isVisible())) {
    await page
      .getByText(/^Prepare the worktree terminal ac/)
      .first()
      .click();
    await expect(entry).toBeVisible();
  }
  if (!findBoard()) {
    await entry.click();
  }
  await expect.poll(() => Boolean(findBoard()), { timeout: 30000 }).toBe(true);
  board = findBoard();
  await expect
    .poll(
      () =>
        call("read")
          .then((s) => s.sessionId)
          .catch(() => ""),
      { timeout: 20000 },
    )
    .toBeTruthy();
}
async function waitForTask(predicate) {
  let observation;
  await expect
    .poll(
      async () => {
        const state = await call("read");
        const task = state.tasks.find((item) => item.id === taskId);
        const dispatch = state.dispatches.find(
          (item) => item.id === task?.currentDispatchId,
        );
        observation = { task, dispatch, state };
        return Boolean(predicate(task, dispatch, state));
      },
      { timeout: 60000 },
    )
    .toBe(true);
  return observation;
}
async function detail() {
  if (!(await board.locator(".orch-detail").isVisible()))
    await board.getByRole("button", { name: new RegExp(title) }).click();
}
async function screenshot(target, name) {
  await target.screenshot({
    path: join(evidence, name),
    animations: "disabled",
  });
  result.screenshots.push(name);
}
async function openTerminalFromTask(marker) {
  await detail();
  await board
    .getByRole("button", { name: "Open execution", exact: true })
    .click();
  const terminal = page.locator(".xterm:visible").last();
  await expect
    .poll(
      async () => {
        if (await terminal.isVisible()) return "terminal";
        if (!board.isClosed() && (await board.getByRole("alert").count()))
          throw new Error(await board.getByRole("alert").first().innerText());
        return "pending";
      },
      { timeout: 30000 },
    )
    .toBe("terminal");
  await verifyTerminalText(terminal, marker);
}
async function verifyTerminalText(terminal, marker) {
  const rows = terminal.locator(".xterm-accessibility-tree > div");
  await expect
    .poll(
      async () => (await rows.allTextContents()).join("").replace(/\s/g, ""),
      {
        timeout: 15000,
      },
    )
    .toContain(marker.replace(/\s/g, ""));
}
async function sendFollowup() {
  const terminal = page.locator(".xterm:visible").last();
  const input = terminal.locator(".xterm-helper-textarea");
  await input.focus();
  await input.pressSequentially(followupInput);
  await input.press("Enter");
  await expect.poll(() => followupRequests, { timeout: 15000 }).toBe(1);
  await verifyTerminalText(terminal, followupOutput);
  await screenshot(page, "task-terminal-followup.png");
  result.checks.push(
    "The current terminal sent a keyboard follow-up and rendered the worker's response.",
  );
}
async function verifyTree(dispatch) {
  assert.ok(dispatch.binding?.worktreeId && dispatch.binding?.ref);
  assert.equal(
    dispatch.binding.terminalId,
    "conversation:" + dispatch.binding.sessionId,
  );
  const rows = git("worktree", "list", "--porcelain")
    .replaceAll("\r\n", "\n")
    .split("\n\n");
  const row = rows.find((s) =>
    s.includes("branch refs/heads/" + dispatch.binding.ref),
  );
  assert.ok(row, "The bound branch must exist in Git's worktree registry");
  const path = row.split("\n")[0].slice("worktree ".length);
  assert.notEqual(
    path.toLowerCase().replaceAll("\\", "/"),
    workspace.toLowerCase().replaceAll("\\", "/"),
  );
  assert.match(
    await readFile(join(path, "sample.txt"), "utf8"),
    /orchestration acceptance/,
  );
  return path;
}
async function checkTerminal(marker, filename) {
  try {
    await openTerminalFromTask(marker);
    await screenshot(page, filename);
    if (
      await page
        .getByText(/Terminal tab unavailable|call terminal_open/i)
        .first()
        .isVisible()
    )
      throw new Error("The terminal displayed an unavailable-tab error.");
    result.checks.push(
      "Visible terminal showed the expected worker output: " + filename,
    );
  } catch (error) {
    result.terminalFailures ??= [];
    result.terminalFailures.push({ phase, error: String(error) });
    await screenshot(page, filename.replace(".png", "-main-failed.png")).catch(
      () => {},
    );
    if (!board.isClosed()) {
      await screenshot(board, filename.replace(".png", "-failed.png")).catch(
        () => {},
      );
      result.terminalFailures.at(-1).diagnostic = await call("open", {
        taskId,
      }).catch((e) => String(e));
    }
  }
}
try {
  console.log(evidence);
  phase = "start team";
  await launch();
  await openTeam();
  await openBoard();
  const initial = await call("read");
  coordinator = initial.sessionId;
  const run = (
    await call("mutate", { type: "createRun", title: "Terminal retries" })
  ).runs.at(-1);
  taskId = (
    await call("mutate", {
      type: "createTask",
      runId: run.id,
      title,
      spec,
      target: {
        kind: "local",
        mode: "terminal",
        worktree: "new",
        roleId: "reviewer",
      },
    })
  ).tasks.at(-1).id;
  phase = "start first worktree";
  await detail();
  await board.getByRole("button", { name: "Start task", exact: true }).click();
  const first = (
    await waitForTask((t, d) => d?.binding?.runId && workerRequests >= 1)
  ).dispatch;
  const firstPath = await verifyTree(first);
  result.first = { id: first.id, binding: first.binding, path: firstPath };
  phase = "open first execution";
  await checkTerminal(spec.slice(0, 22), "first-task-terminal.png");
  result.checks.push(
    "First attempt bound the new task terminal to a separate Git worktree.",
  );
  phase = "stop first execution";
  await openBoard();
  await detail();
  await board.getByRole("button", { name: "Stop", exact: true }).click();
  await waitForTask((t) => t.status === "cancelled");
  phase = "retry";
  await board.getByRole("button", { name: "Retry", exact: true }).click();
  const second = (
    await waitForTask((t, d) => t.status === "completed" && d.attempt === 2)
  ).dispatch;
  const secondPath = await verifyTree(second);
  result.second = { id: second.id, binding: second.binding, path: secondPath };
  assert.notEqual(firstPath, secondPath);
  assert.notEqual(first.binding.terminalId, second.binding.terminalId);
  phase = "open current execution";
  await checkTerminal(secondMarker, "retried-task-terminal.png");
  phase = "send a follow-up through the task terminal";
  try {
    await sendFollowup();
  } catch (error) {
    result.terminalFailures ??= [];
    result.terminalFailures.push({
      phase,
      error: String(error),
      followupRequests,
    });
    await screenshot(page, "followup-failed.png");
  }
  result.checks.push(
    "Retry created a fresh branch, worktree, conversation and terminal.",
  );
  phase = "restart";
  await app.close();
  app = undefined;
  await launch();
  await openBoard();
  const restored = await call("read");
  assert.equal(restored.sessionId, coordinator);
  assert.equal(restored.dispatches.length, 2);
  assert.equal(
    restored.tasks.find((t) => t.id === taskId).currentDispatchId,
    second.id,
  );
  assert.equal(
    restored.dispatches.find((d) => d.id === second.id).binding.terminalId,
    second.binding.terminalId,
  );
  assert.equal(
    restored.messages.filter(
      (m) => m.kind === "report" && m.dispatchId === second.id,
    ).length,
    1,
  );
  await checkTerminal(
    followupRequests ? followupOutput : secondMarker,
    "restored-task-terminal.png",
  );
  result.followupRequests = followupRequests;
  result.checks.push("Restart preserved both attempts and one final report.");
  assert.equal(
    result.terminalFailures?.length ?? 0,
    0,
    "Each task link must reveal its current execution.",
  );
  result.passed = true;
} catch (error) {
  result.failure = { phase, error: String(error.stack) };
  if (board && !board.isClosed())
    result.snapshot = await call("read").catch(() => undefined);
  if (board && !board.isClosed() && taskId) {
    await screenshot(board, "board-failure.png").catch(() => {});
    if (phase.includes("open"))
      result.openDiagnostic = await call("open", { taskId }).catch((e) =>
        String(e),
      );
  }
  if (app)
    result.surfaceInspection = await Promise.all(
      app
        .context()
        .pages()
        .map(async (p) => ({
          url: p.url(),
          terminals: await p
            .locator(".xterm")
            .count()
            .catch(() => -1),
          text: (
            await p
              .locator("body")
              .innerText()
              .catch(() => "")
          ).slice(-1100),
        })),
    );
  if (page && !page.isClosed())
    await screenshot(page, "failure.png").catch(() => {});
  throw error;
} finally {
  await app?.close().catch(() => {});
  server.closeAllConnections();
  server.close();
  await writeFile(join(evidence, "desktop.log"), logs.join(""));
  await writeFile(
    join(evidence, "result.json"),
    JSON.stringify(result, null, 2),
  );
}
