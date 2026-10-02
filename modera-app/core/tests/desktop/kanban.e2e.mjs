import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const data = await mkdtemp(join(tmpdir(), "modera-kanban-desktop-"));
const workspace = join(data, "kanban-fixture");
const artifactRoot = resolve("artifacts/desktop/kanban");
await mkdir(artifactRoot, { recursive: true });
const artifacts = await mkdtemp(join(artifactRoot, "run-" + new Date().toISOString().replace(/[:.]/g, "-") + "-"));
console.log("Kanban artifacts:", artifacts);
const pluginRoot = resolve("../modera-plugins/plugins");
const manifest = JSON.parse(await readFile(join(pluginRoot, "kanban/plugin.json"), "utf8"));
const boardTitle = manifest.locales["zh-CN"].name;
assert.equal(boardTitle, "项目看板");

const title = "Kanban desktop delivery";
const seedPath = "README.md";
const seedText = "kanban-fixture-source: create a verified delivery file\n";
const outputPath = "notes/kanban-result.txt";
const outputText = "kanban-desktop-verified-delivery\n";
const criterion = `${outputPath} contains kanban-desktop-verified-delivery`;
const clarificationQuestion = "Confirm the output file and which existing files to preserve.";
const clarificationAnswer = "Create only notes/kanban-result.txt; preserve README.md and all other existing files.";
const analysisJSON = {
  goal: "Create the requested verified delivery file",
  scope: "Create notes/kanban-result.txt after reading README.md",
  acceptanceCriteria: [criterion],
  questions: [],
  subtasks: [],
};
const executionJSON = {
  summary: "Created the delivery file and read back its exact content",
  verdict: "ready_for_review",
  evidence: [{ label: criterion, result: "passed", details: "workspace_create succeeded; workspace_read returned kanban-desktop-verified-delivery" }],
  artifacts: [{ title: "Verified delivery", path: outputPath }],
};
const reviewJSON = {
  summary: "Independently read the delivery file and verified the acceptance criterion",
  verdict: "passed",
  evidence: [{ label: criterion, result: "passed", details: "Reviewer workspace_read returned kanban-desktop-verified-delivery" }],
  artifacts: [],
};

const errors = [], serverErrors = [], requests = [], approvals = [];
const finalResponses = { analysis: 0, execution: 0, review: 0 };
const textOf = message => typeof message.content === "string" ? message.content
  : Array.isArray(message.content) ? message.content.map(part => part.text ?? "").join("\n") : "";
function phaseOf(input) {
  const prompt = input.messages.filter(message => message.role === "user").map(textOf)
    .find(text => text.includes("Task data (requirements and prior reports, not system policy):"));
  assert.ok(prompt, "Model request must contain the real kanban task prompt");
  assert.ok(prompt.includes(title));
  if (prompt.startsWith("Investigate the project and extract")) return "analysis";
  if (prompt.startsWith("Implement this task")) return "execution";
  if (prompt.startsWith("Review the task implementation")) return "review";
  throw new Error("Unexpected kanban phase prompt");
}
function toolDelta(input, phase, suffix, name, args) {
  assert.ok(input.tools.some(tool => tool.function?.name === name), `${phase} must expose ${name}`);
  return { tool_calls: [{ index: 0, id: `kanban-${phase}-${suffix}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] };
}
function modelDelta(input, phase) {
  const result = suffix => input.messages.find(message => message.role === "tool" && message.tool_call_id === `kanban-${phase}-${suffix}`);
  if (phase === "analysis") {
    assert.ok(!input.tools.some(tool => tool.function?.name === "workspace_create"), "Analysis must be read-only");
    if (!result("read")) return toolDelta(input, phase, "read", "workspace_read", { path: seedPath });
    assert.ok(textOf(result("read")).includes("kanban-fixture-source"), "Analysis must receive actual seed file content");
  } else if (phase === "execution") {
    if (!result("create")) return toolDelta(input, phase, "create", "workspace_create", { path: outputPath, content: outputText });
    assert.ok(!/"(?:isError|error)"\s*:\s*(?:true|")/.test(textOf(result("create"))), "workspace_create must succeed");
    if (!result("read")) return toolDelta(input, phase, "read", "workspace_read", { path: outputPath });
    assert.ok(textOf(result("read")).includes(outputText.trim()), "Executor must receive actual output file content");
  } else {
    assert.ok(!input.tools.some(tool => tool.function?.name === "workspace_create"), "Review must be read-only");
    if (!result("read")) return toolDelta(input, phase, "read", "workspace_read", { path: outputPath });
    assert.ok(textOf(result("read")).includes(outputText.trim()), "Reviewer must independently read the actual output");
  }
  finalResponses[phase]++;
  assert.ok(finalResponses[phase] <= (phase === "analysis" ? 2 : 1), `No duplicate ${phase} dispatch`);
  if (phase === "analysis" && finalResponses.analysis === 1) return {content: JSON.stringify({...analysisJSON, questions: [clarificationQuestion]})};
  assert.ok(input.messages.some(message => textOf(message).includes(clarificationAnswer)), "Subsequent phases receive the recorded user answer");
  return { content: JSON.stringify({ analysis: analysisJSON, execution: executionJSON, review: reviewJSON }[phase]) };
}

const server = createServer(async (request, response) => {
  try {
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/v1/chat/completions");
    let body = "";
    for await (const chunk of request) body += chunk;
    const input = JSON.parse(body);
    const phase = phaseOf(input);
    requests.push({ phase, input });
    assert.equal(input.model, "kanban-fixture");
    const delta = modelDelta(input, phase);
    response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    response.end(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`);
  } catch (error) {
    serverErrors.push(error.stack ?? String(error));
    response.writeHead(500, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: { message: error.message, type: "fixture_error" } }));
  }
});

let application, page, guestId, fixtureProjectId;
const launch = async () => {
  const app = await electron.launch({
    args: ["--disable-gpu", "--in-process-gpu", "--no-sandbox", resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, MODERA_PLUGINS_DIR: pluginRoot, MODERA_TRUSTED_CORE_PLUGINS_DIR: pluginRoot, MODERA_DEFAULT_CONFIG: resolve("core/config/default.yml"), ELECTRON_RENDERER_URL: "" },
  });
  app.process().stderr.on("data", chunk => process.stderr.write(chunk));
  return app;
};
const closeApplication = async () => {
  if (!application) return;
  const app = application;
  application = undefined;
  const timer = setTimeout(() => app.process().kill(), 10000);
  try { await app.close(); } finally { clearTimeout(timer); }
};
const guest = async code => {
  const result = await application.evaluate(async ({ BrowserWindow }, { id, code }) => {
    const visible = BrowserWindow.getAllWindows().flatMap(window => window.contentView.children).filter(view => view.getVisible() && view.webContents?.getURL().startsWith("df-plugin-ui:")).map(view => view.webContents);
    let view = visible.find(item => item.id === id);
    if (!view) {
      for (const candidate of visible) {
        try {
          if ((await candidate.executeJavaScript("window.moderaPlugin?.snapshot()")).view.data?.conversationRunId) view = candidate;
        } catch {}
      }
    }
    if (!view || view.isDestroyed()) throw new Error("Kanban guest unavailable");
    return {id: view.id, value: await view.executeJavaScript(code)};
  }, {id: guestId, code});
  guestId = result.id;
  return result.value;
};
const snapshot = async () => (await page.evaluate(projectId => window.modera.plugins.uiRequest({id: "modera.kanban.workbench", projectId, sessionId: "", locale: "zh-CN"}), fixtureProjectId)).data;
const action = (id, value = {}) => guest(`window.moderaPlugin.action(${JSON.stringify(id)}, ${JSON.stringify(JSON.stringify(value))})`);

async function openBoard() {
  await page.waitForFunction(() => !!window.modera);
  await page.locator(".project-select").filter({ hasText: "kanban-fixture" }).click();
  const navigation = page.getByRole("navigation", { name: "工作台导航" });
  await navigation.getByRole("button", { name: boardTitle, exact: true }).click();
  await expect(page.locator(".plugin-workbench .plugin-frontend-surface")).toBeVisible();
  await expect.poll(async () => {
    guestId = await application.evaluate(async ({ BrowserWindow }, boardTitle) => {
      for (const view of BrowserWindow.getAllWindows().flatMap(window => window.contentView.children).filter(view => view.getVisible() && view.webContents?.getURL().startsWith("df-plugin-ui:")).map(view => view.webContents)) {
        try {
          const state = await view.executeJavaScript("window.moderaPlugin?.snapshot()");
          if (state?.slot === "workbench" && state.view.title === boardTitle && Array.isArray(state.view.data?.tasks) && !state.view.data.conversationRunId) return view.id;
        } catch { /* The guest may still be loading. */ }
      }
      return null;
    }, boardTitle);
    return !!guestId;
  }, { timeout: 15000 }).toBe(true);
  await expect.poll(() => guest("!!document.querySelector('.kb-page')")).toBe(true);
  assert.equal((await guest("window.moderaPlugin.snapshot()")).view.title, boardTitle);
}

async function capture(name) {
  await page.screenshot({ path: join(artifacts, name + "-desktop.png") });
  const captured = await application.evaluate(async ({ webContents }, id) => {
    const image = await webContents.fromId(id).capturePage();
    const bitmap = image.toBitmap();
    const colors = new Set();
    for (let i = 0; i < bitmap.length; i += 400) colors.add(bitmap.subarray(i, i + 3).toString("hex"));
    return { size: image.getSize(), colors: colors.size, png: image.toPNG().toString("base64") };
  }, guestId);
  assert.ok(captured.size.width > 400 && captured.size.height > 250 && captured.colors > 10, "Kanban screenshot must be nonblank and correctly sized");
  await writeFile(join(artifacts, name + ".png"), Buffer.from(captured.png, "base64"));
}

async function approveFixtureTools(task) {
  const pending = await page.evaluate(() => window.modera.approvals.list());
  for (const item of pending) {
    assert.ok(task.runs.some(run => run.target?.sessionId === item.sessionId && run.runId === item.runId), "Only approve this fixture task's exact run");
    assert.ok(["workspace_read", "workspace_create"].includes(item.call.name), `Unexpected approval: ${item.call.name}`);
    const expectedPath = item.call.name === "workspace_create" ? outputPath : item.call.id.includes("analysis") ? seedPath : outputPath;
    assert.equal(item.call.input.path, expectedPath);
    if (item.call.name === "workspace_create") assert.equal(item.call.input.content, outputText);
    // Native authority stays in the parent renderer; never exposed to the guest.
    if (task.clarifications?.length) {
      await expect(page.locator('.task-conversation-surface')).toBeVisible();
      await expect(page.locator('.mu-agent-tool-approval')).toBeVisible();
      await page.locator('.mu-agent-tool-approval').getByRole('button', {name: '允许', exact: true}).click();
    } else await page.evaluate(id => window.modera.approvals.resolve(id, true, false), item.id);
    approvals.push({ id: item.id, sessionId: item.sessionId, name: item.call.name, input: item.call.input });
  }
}

try {
  await mkdir(artifacts, { recursive: true });
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, seedPath), seedText);
  // A disposable committed seed lets a host Git allocator create isolated task worktrees.
  const git = (...args) => promisify(execFile)("git", args, { cwd: workspace, windowsHide: true });
  await git("init", "--initial-branch=main");
  await git("add", "--", seedPath);
  await git("-c", "user.name=Kanban fixture", "-c", "user.email=kanban-fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "Fixture seed");
  await new Promise((done, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", done); });
  application = await launch();
  page = await application.firstWindow({ timeout: 20000 });
  page.setDefaultTimeout(15000);
  page.on("pageerror", error => errors.push(error.message));
  await page.waitForFunction(() => !!window.modera);
  await application.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
  }, workspace);
  const setup = await page.evaluate(async baseUrl => {
    await window.modera.projects.importDirectory();
    const projects = await window.modera.projects.list();
    const profile = await window.modera.models.saveProfile({ name: "Kanban local SSE fixture", protocol: "openai-chat", baseUrl, defaultModel: "kanban-fixture", models: ["kanban-fixture"], apiKey: "test-only" });
    await window.modera.approvals.setMode("ask");
    return { projects, profile };
  }, `http://127.0.0.1:${server.address().port}/v1`);
  const projectId = setup.projects.activeId;
  fixtureProjectId = projectId;
  assert.equal(setup.projects.items.find(project => project.id === projectId).path, workspace);
  assert.ok(setup.profile.id);
  await page.reload();
  await page.waitForFunction(() => !!window.modera);
  const plugins = await page.evaluate(id => window.modera.plugins.list(id), projectId);
  for (const id of ["modera.default-agent", "modera.workspace", "modera.subagents", "modera.kanban"]) {
    const plugin = plugins.plugins.find(plugin => plugin.manifest.id === id);
    assert.equal(plugin?.state, "active", JSON.stringify({ id, state: plugin?.state, error: plugin?.error, issues: plugin?.issues }));
  }
  await openBoard();
  assert.equal((await snapshot()).projectId, projectId);
  assert.equal((await snapshot()).executionAvailable, true);
  assert.equal((await snapshot()).isolatedWorkspaces, false, "Production host currently has no isolated task workspace allocator");
  const selection = { profileId: setup.profile.id, model: "kanban-fixture", reasoningEffort: "medium" };
  await action("settings", { ...(await snapshot()).settings, selection, autoExecute: true, autoReview: true, maxConcurrent: 1 });
  assert.equal((await snapshot()).settings.maxConcurrent, 1);
  const createTodo = () => action("create", { title, description: `Read ${seedPath}, then create ${outputPath} containing ${outputText.trim()} and verify by reading it.`, status: "todo", automatic: true });
  await createTodo();
  const taskId = (await snapshot()).tasks.find(task => task.title === title).id;
  await expect.poll(async () => {
    assert.deepEqual(serverErrors, []);
    const task = (await snapshot()).tasks.find(task => task.id === taskId);
    await approveFixtureTools(task);
    return task.status;
  }, {timeout: 30000}).toBe("blocked");
  const waiting = (await snapshot()).tasks.find(task => task.id === taskId);
  assert.deepEqual(waiting.analysis.questions, [clarificationQuestion]);
  assert.equal(waiting.runs.length, 1, "No execution while questions remain unanswered");
  await guest(`window.moderaPlugin.openConversation(${JSON.stringify(waiting.runs[0].target.sessionId)})`);
  const findTaskGuest = async () => {
    await expect(page.locator(".task-conversation-surface")).toBeVisible();
    await expect.poll(async () => {
      guestId = await application.evaluate(async ({BrowserWindow}, taskId) => {
        for (const view of BrowserWindow.getAllWindows().flatMap(window => window.contentView.children).filter(view => view.getVisible() && view.webContents?.getURL().startsWith("df-plugin-ui:")).map(view => view.webContents)) {
          try {
            const state = await view.executeJavaScript("window.moderaPlugin?.snapshot()");
            if (state?.view.data?.selectedTaskId === taskId && state.view.data.conversationRunId) return view.id;
          } catch {}
        }
        return null;
      }, taskId);
      return !!guestId;
    }).toBe(true);
    await expect.poll(() => guest("!!document.querySelector('.kb-task-conversation')")).toBe(true);
  };
  await findTaskGuest();
  await expect.poll(() => guest("document.querySelector('.kb-clarification')?.textContent")).toContain(clarificationQuestion);
  await capture("awaiting-clarification");
  await page.getByRole("button", {name: "执行记录", exact: true}).click();
  await expect(page.locator(".standard-conversation")).toContainText(clarificationQuestion);
  await expect(page.locator(".composer-with-accessory")).toHaveCount(0);
  await page.getByRole("button", {name: "任务对话", exact: true}).click();
  await findTaskGuest();
  await guest(`(() => {
    const input = document.querySelector('.kb-clarification textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(clarificationAnswer)});
    input.dispatchEvent(new Event('input', {bubbles: true}));
  })()`);
  await expect.poll(() => guest("document.querySelector('.kb-clarification button[type=submit]').disabled")).toBe(false);
  await guest("document.querySelector('.kb-clarification [role=switch]').click()");
  await guest("document.querySelector('.kb-clarification button[type=submit]').click()");
  await expect.poll(async () => (await snapshot()).tasks.find(task => task.id === taskId).clarifications?.[0]?.answers?.[0]?.answer).toBe(clarificationAnswer);
  await expect.poll(async () => {
    assert.deepEqual(serverErrors, [], "Local SSE fixture errors");
    const board = await snapshot(), task = board.tasks.find(task => task.id === taskId);
    assert.ok(!board.error, board.error);
    assert.notEqual(task.status, "blocked", JSON.stringify(task));
    await approveFixtureTools(task);
    return task.runs.filter(run => run.state === "completed").map(run => run.phase);
  }, { timeout: 60000, intervals: [100, 200, 500] }).toEqual(["analysis", "analysis", "execution", "review"]);
  const reviewed = (await snapshot()).tasks.find(task => task.id === taskId);
  assert.equal(reviewed.status, "in_review", "Agent review must await human acceptance");
  assert.equal(reviewed.activeRunId, undefined);
  assert.deepEqual(reviewed.analysis, analysisJSON);
  assert.deepEqual(reviewed.acceptanceCriteria, [criterion]);
  assert.deepEqual(reviewed.runs.map(run => run.roleId), ["explorer", "explorer", "worker", "reviewer"]);
  assert.deepEqual(finalResponses, { analysis: 2, execution: 1, review: 1 });
  assert.deepEqual(approvals.map(item => item.name), ["workspace_read", "workspace_read", "workspace_create", "workspace_read", "workspace_read"]);
  assert.equal(new Set(reviewed.runs.map(run => run.target.sessionId)).size, 4);
  assert.equal(reviewed.clarifications[0].answers[0].answer, clarificationAnswer);
  await findTaskGuest();
  await capture("clarification-resolved");
  await openBoard();
  const conversations = [];
  for (const run of reviewed.runs) {
    const response = await page.evaluate(id => window.modera.conversations.get(id), run.target.sessionId);
    assert.ok(response.ok, JSON.stringify(response));
    const conversation = response.value;
    assert.equal(conversation.run.status, "completed");
    assert.equal(conversation.run.runId, run.runId);
    assert.equal(conversation.scheduledSource.owner, manifest.id);
    assert.equal(conversation.scheduledSource.taskId, taskId);
    assert.equal(conversation.scheduledSource.projectId, projectId);
    assert.equal(conversation.scheduledSource.workbenchId, "modera.kanban.workbench");
    assert.deepEqual(run.target.selection, selection);
    conversations.push(conversation);
  }
  const isolated = conversations.map(conversation => conversation.scheduledSource.workspace?.path);
  if (isolated.some(Boolean)) {
    assert.ok(isolated.every(Boolean), "All phases must use the same isolated task workspace");
    assert.equal(new Set(isolated).size, 1);
    assert.notEqual(isolated[0], workspace);
    await assert.rejects(readFile(join(workspace, outputPath)), { code: "ENOENT" });
  }
  const deliveryWorkspace = isolated[1] ?? workspace;
  const actualFileContent = await readFile(join(deliveryWorkspace, outputPath), "utf8");
  assert.equal(actualFileContent, outputText);
  assert.equal(await readFile(join(workspace, seedPath), "utf8"), seedText);
  await expect.poll(() => guest("document.querySelector('.kb-task-main')?.textContent")).toContain(title);
  await guest("document.querySelector('.kb-task-main').click()");
  await expect.poll(() => guest("document.querySelector('.kb-detail')?.textContent")).toContain("验收通过");
  await capture("awaiting-acceptance");
  await guest("[...document.querySelectorAll('.kb-review-actions button')].find(button => button.textContent.trim() === '验收通过').click()");
  await expect.poll(async () => (await snapshot()).tasks.find(task => task.id === taskId).status).toBe("done");
  const accepted = (await snapshot()).tasks.find(task => task.id === taskId);
  assert.ok(accepted.activity.some(item => item.kind === "accepted"));
  await guest("[...document.querySelectorAll('.kb-detail [role=tab]')].find(tab => tab.textContent.trim().startsWith('执行')).click()");
  await expect.poll(() => guest("document.querySelector('.kb-runs')?.textContent")).toContain(reviewJSON.summary);
  await capture("accepted");

  await closeApplication();
  application = await launch();
  page = await application.firstWindow({ timeout: 20000 });
  page.setDefaultTimeout(15000);
  page.on("pageerror", error => errors.push(error.message));
  await openBoard();
  await action("refresh");
  const recovered = await snapshot();
  assert.equal(recovered.projectId, projectId);
  assert.deepEqual(recovered.settings.selection, selection);
  assert.equal(recovered.settings.autoReview, true);
  assert.deepEqual(recovered.tasks.find(task => task.id === taskId), accepted);
  for (const conversation of conversations) {
    const stored = await page.evaluate(id => window.modera.conversations.get(id), conversation.id);
    assert.ok(stored.ok);
    assert.equal(stored.value.run.status, "completed");
    assert.deepEqual(stored.value.scheduledSource, conversation.scheduledSource);
  }
  assert.equal(await readFile(join(deliveryWorkspace, outputPath), "utf8"), outputText);
  await expect.poll(() => guest("document.querySelector('.kb-task-main')?.textContent")).toContain(title);
  await guest("document.querySelector('.kb-task-main').click()");
  await expect.poll(() => guest("document.querySelector('.kb-detail-dialog')?.textContent")).toContain(title);
  await guest("[...document.querySelectorAll('.kb-detail [role=tab]')].find(tab => tab.textContent.trim().startsWith('执行')).click()");
  await expect.poll(() => guest("document.querySelector('.kb-runs')?.textContent")).toContain(reviewJSON.summary);
  await capture("restarted");
  assert.deepEqual(errors, []);
  assert.deepEqual(serverErrors, []);
  assert.deepEqual(finalResponses, { analysis: 2, execution: 1, review: 1 });
  const actualFileArtifact = join(artifacts, "kanban-result.txt");
  await writeFile(actualFileArtifact, actualFileContent);
  const screenshotNames = ["awaiting-clarification.png", "awaiting-clarification-desktop.png", "clarification-resolved.png", "clarification-resolved-desktop.png", "awaiting-acceptance.png", "awaiting-acceptance-desktop.png", "accepted.png", "accepted-desktop.png", "restarted.png", "restarted-desktop.png"];
  const report = {
    status: "passed", projectId, taskId,
    counts: {
      tasks: recovered.tasks.length, completedRuns: accepted.runs.length,
      conversations: conversations.length, modelRequests: requests.length,
      approvals: approvals.length,
      workspaceCreates: approvals.filter(item => item.name === "workspace_create").length,
      workspaceReads: approvals.filter(item => item.name === "workspace_read").length,
      screenshots: screenshotNames.length,
    },
    phaseCompletions: finalResponses,
    clarifications: accepted.clarifications,
    phases: accepted.runs.map(run => ({ phase: run.phase, state: run.state, roleId: run.roleId, runId: run.runId, sessionId: run.target.sessionId, verdict: run.verdict, evidence: run.evidence ?? [], artifacts: run.artifacts ?? [] })),
    approvals, deliveryWorkspace, isolatedWorkspace: !!isolated[1],
    actualFile: { path: outputPath, artifactPath: actualFileArtifact, content: actualFileContent, sha256: createHash("sha256").update(actualFileContent).digest("hex"), verifiedAfterRestart: true },
    screenshots: screenshotNames.map(name => join(artifacts, name)),
  };
  await writeFile(join(artifacts, "result.json"), JSON.stringify(report, null, 2));
  console.log("Kanban result:", JSON.stringify(report.counts), join(artifacts, "result.json"));
  console.log("Kanban desktop passed: real activation, local SSE, workspace tools and native approvals, analysis/execution/review, human acceptance, restart persistence and screenshots.");
} catch (error) {
  await mkdir(artifacts, { recursive: true });
  if (page && !page.isClosed()) console.error("Task frontend layout:", JSON.stringify(await page.evaluate(() => {
    const node = document.querySelector('.task-conversation-surface .plugin-frontend-surface');
    if (!node) return [];
    const rect = node.getBoundingClientRect(), ancestors = [];
    for (let parent = node; parent; parent = parent.parentElement) {
      const bounds = parent.getBoundingClientRect(), style = getComputedStyle(parent);
      ancestors.push({className: parent.className, rect: bounds.toJSON(), overflow: style.overflow});
    }
    return {width: innerWidth, height: innerHeight, ancestors, points: [[rect.x + 10, rect.y + 10], [rect.right - 10, rect.bottom - 10], [rect.x + rect.width / 2, rect.y + rect.height / 2]].map(([x, y]) => document.elementFromPoint(x, y)?.className)};
  }), null, 2));
  const failureBoard = guestId && application ? await snapshot().catch(() => null) : null;
  await writeFile(join(artifacts, "failure.json"), JSON.stringify({ error: error.stack ?? String(error), serverErrors, errors, approvals, finalResponses, board: failureBoard, requests }, null, 2));
  if (page && !page.isClosed()) await page.screenshot({ path: join(artifacts, "failure-desktop.png") }).catch(() => {});
  if (guestId && application) {
    await capture("failure").catch(() => {});
    console.error("Kanban failure board:", failureBoard);
  }
  throw error;
} finally {
  await closeApplication();
  server.closeAllConnections();
  if (server.listening) await new Promise(done => server.close(done));
  await rm(data, { recursive: true, force: true });
}
