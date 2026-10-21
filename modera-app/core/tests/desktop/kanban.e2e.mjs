import { bundledPluginPath } from "./bundled-plugins.mjs";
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
const artifacts = await mkdtemp(
  join(
    artifactRoot,
    "run-" + new Date().toISOString().replace(/[:.]/g, "-") + "-",
  ),
);
console.log("Kanban artifacts:", artifacts);
const pluginRoot = bundledPluginPath("");
const manifest = JSON.parse(
  await readFile(join(pluginRoot, "kanban/plugin.json"), "utf8"),
);
const boardTitle = manifest.locales["zh-CN"].name;
assert.equal(boardTitle, "项目看板");

const title = "Kanban desktop delivery";
const seedPath = "README.md";
const seedText = "kanban-fixture-source: create a verified delivery file\n";
const outputPath = "notes/kanban-result.txt";
const outputText = "kanban-desktop-verified-delivery\n";
const worktreeTitle = "Worktree desktop delivery";
const worktreeFile = "worktree-delivery.txt";
const worktreeText = "worktree-desktop-verified-delivery\n";
const worktreeCommitCommand = `git add -- ${worktreeFile}; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; git commit -m 'Fixture worktree delivery'`;
const criterion = `${outputPath} contains kanban-desktop-verified-delivery`;
const clarificationQuestion =
  "Confirm the output file and which existing files to preserve.";
const clarificationAnswer =
  "Create only notes/kanban-result.txt; preserve README.md and all other existing files.";
const analysisMessage =
  "I read README.md and need your confirmation before proceeding.";
const blockedTitle = "Kanban desktop blocked requirement";
const blockedReason =
  "The required external specification is unavailable; no workspace changes were made.";
const analysisReport = {
  action: "analysis",
  goal: "Create the requested verified delivery file",
  scope: `Create notes/kanban-result.txt after reading README.md. ${clarificationAnswer}`,
  acceptanceCriteria: [criterion],
  subtasks: [],
};
const deliveryReport = {
  action: "delivery",
  summary: "Created the delivery file and read back its exact content",
  evidence: [
    {
      label: criterion,
      result: "passed",
      details:
        "filesystem_create succeeded; filesystem_read returned kanban-desktop-verified-delivery",
    },
  ],
  artifacts: [{ title: "Verified delivery", path: outputPath }],
};
const reviewReport = {
  action: "review",
  summary:
    "Independently read the delivery file and verified the acceptance criterion",
  verdict: "passed",
  evidence: [
    {
      label: criterion,
      result: "passed",
      details:
        "Reviewer filesystem_read returned kanban-desktop-verified-delivery",
    },
  ],
  artifacts: [],
};
const blockedReport = { action: "blocked", summary: blockedReason };
const recoveryTitle = "Kanban desktop missing analysis report";
const recoveryFollowUp =
  "Please submit the missing analysis report using the confirmed read-only boundary.";
const recoveryReport = {
  action: "analysis",
  goal: "Record the read-only fixture investigation",
  scope: "Read README.md and preserve all existing files.",
  acceptanceCriteria: ["README.md retains kanban-fixture-source"],
  subtasks: [],
};
const recoveryMessages = {
  unreported:
    "## Investigation complete\n\nI read `README.md` and preserved all existing files. I have not submitted the analysis report yet.",
  reported:
    "## Analysis recorded\n\nThe read-only investigation and acceptance criterion are now recorded on the board.",
};
const finalMessages = {
  analysis:
    "## Requirement confirmed\n\nI will create `notes/kanban-result.txt` and preserve all existing files. The analysis report is recorded on the board.",
  execution:
    "## Delivery ready for review\n\nCreated `notes/kanban-result.txt` and verified its content by reading it back. Evidence and the artifact are recorded on the board.",
  review:
    "## Review passed\n\nI independently read `notes/kanban-result.txt` and verified the acceptance criterion. Human acceptance is still required.",
  blocked: `## Requirement blocked\n\n${blockedReason}`,
};

const errors = [],
  serverErrors = [],
  requests = [],
  approvals = [];
const worktreeRequests = [];
const worktreeApprovals = [];
const workflowRequests = [];
let releaseWorkflowPair;
const workflowPair = new Promise((resolve) => {
  releaseWorkflowPair = resolve;
});
const finalResponses = { analysis: 0, execution: 0, review: 0, blocked: 0 };
const reportCalls = [];
const recoveryFinalResponses = { unreported: 0, reported: 0 };
let questionCalls = 0;
const textOf = (message) =>
  typeof message.content === "string"
    ? message.content
    : Array.isArray(message.content)
      ? message.content.map((part) => part.text ?? "").join("\n")
      : "";
function phaseOf(input) {
  const prompt = input.messages
    .filter((message) => message.role === "user")
    .map(textOf)
    .find((text) => /^(Investigate|Implement|Review)\b/.test(text));
  assert.ok(prompt, "Model request must contain the real kanban task prompt");
  const blocked = prompt.includes(blockedTitle);
  const recovery = prompt.includes(recoveryTitle);
  assert.ok(
    prompt.includes(blocked ? blockedTitle : recovery ? recoveryTitle : title),
  );
  assert.ok(
    !prompt.includes("Return ONLY JSON"),
    "Task prompts must request normal chat and report tools",
  );
  if (prompt.startsWith("Investigate"))
    return { phase: "analysis", blocked, recovery };
  if (prompt.startsWith("Implement") || prompt.startsWith("Review")) {
    assert.ok(
      prompt.includes(clarificationAnswer),
      "Later phases must receive the user-confirmed boundary through the analysis report",
    );
    return {
      phase: prompt.startsWith("Implement") ? "execution" : "review",
      blocked,
      recovery,
    };
  }
  throw new Error("Unexpected kanban phase prompt");
}
function toolDelta(input, phase, suffix, name, args) {
  assert.ok(
    input.tools.some((tool) => tool.function?.name === name),
    `${phase} must expose ${name}`,
  );
  return {
    tool_calls: [
      {
        index: 0,
        id: `kanban-${phase}-${suffix}`,
        type: "function",
        function: { name, arguments: JSON.stringify(args) },
      },
    ],
  };
}
function assertToolSuccess(message, name) {
  assert.ok(
    !/"(?:isError|error)"\s*:\s*(?:true|")|"ok"\s*:\s*false/.test(
      textOf(message),
    ),
    `${name} must succeed: ${textOf(message)}`,
  );
}
function modelDelta(input, phase, blocked, recovery) {
  if (recovery) {
    assert.equal(
      phase,
      "analysis",
      "Missing-report recovery must stay in the original phase",
    );
    assert.ok(
      !input.tools.some((tool) => tool.function?.name === "filesystem_create"),
      "Recovery analysis must remain read-only",
    );
    const result = (suffix) =>
      input.messages.find(
        (message) =>
          message.role === "tool" &&
          message.tool_call_id === `kanban-recovery-${suffix}`,
      );
    if (!result("read"))
      return toolDelta(input, "recovery", "read", "filesystem_read", {
        path: seedPath,
      });
    assertToolSuccess(result("read"), "filesystem_read");
    assert.ok(textOf(result("read")).includes("kanban-fixture-source"));
    if (
      !input.messages.some(
        (message) =>
          message.role === "user" && textOf(message) === recoveryFollowUp,
      )
    ) {
      assert.equal(
        ++recoveryFinalResponses.unreported,
        1,
        "End the initial turn without a business report once",
      );
      return { content: recoveryMessages.unreported };
    }
    if (!result("report")) {
      reportCalls.push({
        phase,
        blocked: false,
        recovery: true,
        input: recoveryReport,
      });
      return toolDelta(
        input,
        "recovery",
        "report",
        "kanban_report",
        recoveryReport,
      );
    }
    assertToolSuccess(result("report"), "kanban_report");
    assert.equal(JSON.parse(textOf(result("report"))).submitted, true);
    assert.equal(
      ++recoveryFinalResponses.reported,
      1,
      "Submit the missing report in the ordinary follow-up once",
    );
    return { content: recoveryMessages.reported };
  }
  const key = blocked ? "blocked" : phase;
  const result = (suffix) =>
    input.messages.find(
      (message) =>
        message.role === "tool" &&
        message.tool_call_id === `kanban-${key}-${suffix}`,
    );
  assert.ok(
    input.tools.some((tool) => tool.function?.name === "kanban_report"),
    "The main Kanban plugin must expose kanban_report to every role",
  );
  if (blocked) {
    assert.equal(
      phase,
      "analysis",
      "A blocked report must not dispatch execution or review",
    );
    assert.ok(
      !input.tools.some((tool) => tool.function?.name === "filesystem_create"),
      "Blocked analysis must be read-only",
    );
    if (!result("read"))
      return toolDelta(input, key, "read", "filesystem_read", {
        path: seedPath,
      });
    assertToolSuccess(result("read"), "filesystem_read");
    assert.ok(textOf(result("read")).includes("kanban-fixture-source"));
  } else if (phase === "analysis") {
    assert.ok(
      !input.tools.some((tool) => tool.function?.name === "filesystem_create"),
      "Analysis must be read-only",
    );
    if (!result("read"))
      return toolDelta(input, phase, "read", "filesystem_read", {
        path: seedPath,
      });
    assertToolSuccess(result("read"), "filesystem_read");
    assert.ok(
      textOf(result("read")).includes("kanban-fixture-source"),
      "Analysis must receive actual seed file content",
    );
    if (!result("question")) {
      assert.equal(
        ++questionCalls,
        1,
        "Ask once and wait for the real native answer",
      );
      return {
        content: analysisMessage,
        ...toolDelta(input, phase, "question", "ask_user_question", {
          question: clarificationQuestion,
        }),
      };
    }
    const answer = JSON.parse(textOf(result("question")));
    assert.equal(answer.answered, true);
    assert.equal(answer.cancelled, false);
    assert.deepEqual(
      answer.answers,
      [clarificationAnswer],
      "Analysis must receive the native question tool result",
    );
  } else if (phase === "execution") {
    if (!result("create"))
      return toolDelta(input, phase, "create", "filesystem_create", {
        path: outputPath,
        content: outputText,
      });
    assertToolSuccess(result("create"), "filesystem_create");
    if (!result("read"))
      return toolDelta(input, phase, "read", "filesystem_read", {
        path: outputPath,
      });
    assertToolSuccess(result("read"), "filesystem_read");
    assert.ok(
      textOf(result("read")).includes(outputText.trim()),
      "Executor must receive actual output file content",
    );
  } else {
    assert.ok(
      !input.tools.some((tool) => tool.function?.name === "filesystem_create"),
      "Review must be read-only",
    );
    if (!result("read"))
      return toolDelta(input, phase, "read", "filesystem_read", {
        path: outputPath,
      });
    assertToolSuccess(result("read"), "filesystem_read");
    assert.ok(
      textOf(result("read")).includes(outputText.trim()),
      "Reviewer must independently read the actual output",
    );
  }
  const report = {
    analysis: analysisReport,
    execution: deliveryReport,
    review: reviewReport,
    blocked: blockedReport,
  }[key];
  if (!result("report")) {
    assert.ok(
      !Object.hasOwn(report, "taskId") && !Object.hasOwn(report, "id"),
      "Tool context owns the task",
    );
    assert.ok(
      !Object.hasOwn(report, "questions"),
      "Questions belong to native interaction, not reports",
    );
    reportCalls.push({ phase, blocked, input: report });
    return toolDelta(input, key, "report", "kanban_report", report);
  }
  assertToolSuccess(result("report"), "kanban_report");
  assert.equal(
    JSON.parse(textOf(result("report"))).submitted,
    true,
    "Receive a successful report submission before the conversational final",
  );
  assert.equal(++finalResponses[key], 1, `No duplicate ${key} dispatch`);
  return { content: finalMessages[key] };
}

const server = createServer(async (request, response) => {
  try {
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/v1/chat/completions");
    let body = "";
    for await (const chunk of request) body += chunk;
    const input = JSON.parse(body);
    if (
      input.messages.some(
        (message) =>
          message.role === "user" && textOf(message).includes(worktreeTitle),
      )
    ) {
      worktreeRequests.push(input);
      assert.equal(input.model, "kanban-fixture");
      const create = input.messages.find(
        (message) =>
          message.role === "tool" &&
          message.tool_call_id === "kanban-worktree-create",
      );
      const commit = input.messages.find(
        (message) =>
          message.role === "tool" &&
          message.tool_call_id === "kanban-worktree-commit",
      );
      let delta;
      if (!create)
        delta = toolDelta(input, "worktree", "create", "filesystem_create", {
          path: worktreeFile,
          content: worktreeText,
        });
      else if (!commit) {
        assertToolSuccess(create, "filesystem_create");
        delta = toolDelta(input, "worktree", "commit", "terminal_execute", {
          description: "提交工作副本任务改动",
          command: worktreeCommitCommand,
        });
      } else {
        assertToolSuccess(commit, "terminal_execute");
        delta = {
          content:
            "Task branch contains the committed and verified worktree delivery.",
        };
      }
      response.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
      });
      response.end(
        `data: ${JSON.stringify({ choices: [{ delta, finish_reason: delta.tool_calls ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`,
      );
      return;
    }
    const workflowInput =
      input.messages
        .filter((message) => message.role === "user")
        .map(textOf)
        .at(-1) ?? "";
    const workflowKind = workflowInput.startsWith("执行第 1 步：wf-alpha-task")
      ? "alpha"
      : workflowInput.startsWith("执行第 2 步：wf-beta-task")
        ? "beta"
        : workflowInput.startsWith("执行第 3 步：wf-join-task")
          ? "join"
          : undefined;
    if (workflowKind) {
      assert.equal(input.model, "kanban-fixture");
      workflowRequests.push({ kind: workflowKind, input });
      if (workflowKind !== "join") {
        if (
          workflowRequests.filter(
            (item) => item.kind === "alpha" || item.kind === "beta",
          ).length === 2
        )
          releaseWorkflowPair();
        let timeout;
        try {
          await Promise.race([
            workflowPair,
            new Promise((_, reject) => {
              timeout = setTimeout(
                () =>
                  reject(new Error("Workflow parallel nodes did not overlap")),
                10000,
              );
            }),
          ]);
        } finally {
          clearTimeout(timeout);
        }
      } else {
        assert.match(workflowInput, /WF_ALPHA_DONE/);
        assert.match(workflowInput, /WF_BETA_DONE/);
        assert.doesNotMatch(workflowInput, /WF_ALPHA_REPORT|WF_BETA_REPORT/);
      }
      const content = {
        alpha: "WF_ALPHA_REPORT\n<handoff>WF_ALPHA_DONE</handoff>",
        beta: "WF_BETA_REPORT\n<handoff>WF_BETA_DONE</handoff>",
        join: "WF_JOIN_DONE",
      }[workflowKind];
      response.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
      });
      response.end(
        `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
      );
      return;
    }
    const { phase, blocked, recovery } = phaseOf(input);
    requests.push({ phase, blocked, recovery, input });
    assert.equal(input.model, "kanban-fixture");
    const delta = modelDelta(input, phase, blocked, recovery);
    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
    });
    response.end(
      `data: ${JSON.stringify({ choices: [{ delta, finish_reason: delta.tool_calls ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`,
    );
  } catch (error) {
    serverErrors.push(error.stack ?? String(error));
    response.writeHead(500, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        error: { message: error.message, type: "fixture_error" },
      }),
    );
  }
});

let application, page, guestId, fixtureProjectId, nativeSessionId;
const launch = async () => {
  const app = await electron.launch({
    args: [
      "--disable-gpu",
      "--in-process-gpu",
      "--no-sandbox",
      resolve("core/tests/desktop/bootstrap.mjs"),
    ],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      MODERA_PLUGINS_DIR: pluginRoot,
      MODERA_TRUSTED_CORE_PLUGINS_DIR: pluginRoot,
      MODERA_DEFAULT_CONFIG: resolve("core/config/default.yml"),
      ELECTRON_RENDERER_URL: "",
    },
  });
  app.process().stderr.on("data", (chunk) => process.stderr.write(chunk));
  return app;
};
const closeApplication = async () => {
  if (!application) return;
  const app = application;
  application = undefined;
  const timer = setTimeout(() => app.process().kill(), 10000);
  try {
    await app.close();
  } finally {
    clearTimeout(timer);
  }
};
const guest = async (code) => {
  const result = await application.evaluate(
    async ({ BrowserWindow }, { id, code, boardTitle }) => {
      const visible = BrowserWindow.getAllWindows()
        .flatMap((window) => window.contentView.children)
        .filter(
          (view) =>
            view.getVisible() &&
            view.webContents?.getURL().startsWith("df-plugin-ui:"),
        )
        .map((view) => view.webContents);
      let view = visible.find((item) => item.id === id);
      if (!view) {
        for (const candidate of visible) {
          try {
            const state = await candidate.executeJavaScript(
              "window.palPlugin?.snapshot()",
            );
            if (
              state?.slot === "pal.ui.workbench" &&
              state.view.title === boardTitle &&
              Array.isArray(state.view.data?.tasks)
            )
              view = candidate;
          } catch {}
        }
      }
      if (!view || view.isDestroyed())
        throw new Error("Kanban guest unavailable");
      return { id: view.id, value: await view.executeJavaScript(code) };
    },
    { id: guestId, code, boardTitle },
  );
  guestId = result.id;
  return result.value;
};
const snapshot = async () =>
  (
    await page.evaluate(
      (projectId) =>
        window.modera.plugins.uiRequest({
          id: "modera.kanban.workbench",
          projectId,
          sessionId: "",
          locale: "zh-CN",
        }),
      fixtureProjectId,
    )
  ).data;
const action = (id, value = {}) =>
  guest(
    `window.palPlugin.action(${JSON.stringify(id)}, ${JSON.stringify(JSON.stringify(value))})`,
  );

async function openBoard() {
  nativeSessionId = undefined;
  await page.waitForFunction(() => !!window.modera);
  const project = page
    .locator(".project-select")
    .filter({ hasText: "kanban-fixture" });
  if (await project.isVisible()) await project.click();
  const navigation = page.getByRole("navigation", { name: "工作台导航" });
  await navigation
    .getByRole("button", { name: boardTitle, exact: true })
    .click();
  await expect(
    page.locator(".plugin-workbench .plugin-frontend-surface"),
  ).toBeVisible();
  await expect
    .poll(
      async () => {
        guestId = await application.evaluate(
          async ({ BrowserWindow }, boardTitle) => {
            for (const view of BrowserWindow.getAllWindows()
              .flatMap((window) => window.contentView.children)
              .filter(
                (view) =>
                  view.getVisible() &&
                  view.webContents?.getURL().startsWith("df-plugin-ui:"),
              )
              .map((view) => view.webContents)) {
              try {
                const state = await view.executeJavaScript(
                  "window.palPlugin?.snapshot()",
                );
                if (
                  state?.slot === "pal.ui.workbench" &&
                  state.view.title === boardTitle &&
                  Array.isArray(state.view.data?.tasks)
                )
                  return view.id;
              } catch {
                /* The guest may still be loading. */
              }
            }
            return null;
          },
          boardTitle,
        );
        return !!guestId;
      },
      { timeout: 15000 },
    )
    .toBe(true);
  await expect
    .poll(() => guest("!!document.querySelector('.kb-page')"))
    .toBe(true);
  assert.equal(
    (await guest("window.palPlugin.snapshot()")).view.title,
    boardTitle,
  );
}

async function capture(name, native = false) {
  await page.screenshot({ path: join(artifacts, name + "-desktop.png") });
  const contentId = native
    ? await (
        await application.browserWindow(page)
      ).evaluate((window) => window.webContents.id)
    : guestId;
  const captured = await application.evaluate(async ({ webContents }, id) => {
    const image = await webContents.fromId(id).capturePage();
    const bitmap = image.toBitmap();
    const colors = new Set();
    for (let i = 0; i < bitmap.length; i += 400)
      colors.add(bitmap.subarray(i, i + 3).toString("hex"));
    return {
      size: image.getSize(),
      colors: colors.size,
      png: image.toPNG().toString("base64"),
    };
  }, contentId);
  assert.ok(
    captured.size.width > 400 &&
      captured.size.height > 250 &&
      captured.colors > 10,
    "Board/native chat screenshot must be nonblank and correctly sized",
  );
  await writeFile(
    join(artifacts, name + ".png"),
    Buffer.from(captured.png, "base64"),
  );
}

async function approveFixtureTools(task) {
  const pending = await page.evaluate(() => window.modera.approvals.list());
  for (const item of pending) {
    const run = task.runs.find(
      (run) =>
        run.target?.sessionId === item.sessionId && run.runId === item.runId,
    );
    assert.ok(run, "Only approve this fixture task's exact run");
    assert.ok(
      ["filesystem_read", "filesystem_create", "kanban_report"].includes(
        item.call.name,
      ),
      `Unexpected approval: ${item.call.name}`,
    );
    if (item.call.name === "kanban_report") {
      const expectedReport =
        task.title === blockedTitle
          ? blockedReport
          : task.title === recoveryTitle
            ? recoveryReport
            : {
                analysis: analysisReport,
                execution: deliveryReport,
                review: reviewReport,
              }[run.phase];
      assert.deepEqual(
        item.call.input,
        expectedReport,
        "Approve only this phase's exact fixture report",
      );
    } else {
      const expectedPath =
        item.call.name === "filesystem_create"
          ? outputPath
          : run.phase === "analysis"
            ? seedPath
            : outputPath;
      assert.equal(item.call.input.path, expectedPath);
      if (item.call.name === "filesystem_create")
        assert.equal(item.call.input.content, outputText);
    }
    // Native authority stays in the parent renderer; never exposed to the guest.
    if (nativeSessionId === item.sessionId) {
      await expect(page.locator(".mu-agent-tool-approval")).toBeVisible();
      await page
        .locator(".mu-agent-tool-approval")
        .getByRole("button", { name: "允许", exact: true })
        .click();
    } else
      await page.evaluate(
        (id) => window.modera.approvals.resolve(id, true, false),
        item.id,
      );
    approvals.push({
      id: item.id,
      sessionId: item.sessionId,
      runId: item.runId,
      name: item.call.name,
      input: item.call.input,
    });
  }
}

async function approveWorktreeTools() {
  const pending = await page.evaluate(() => window.modera.approvals.list());
  for (const item of pending) {
    assert.ok(
      ["filesystem_create", "terminal_execute"].includes(item.call.name),
      `Unexpected Worktree approval: ${item.call.name}`,
    );
    const conversation = await page.evaluate(
      (id) => window.modera.conversations.get(id),
      item.sessionId,
    );
    assert.ok(conversation.ok, JSON.stringify(conversation));
    assert.equal(conversation.value.scheduledSource.owner, "modera.worktree");
    assert.equal(conversation.value.run.runId, item.runId);
    if (item.call.name === "filesystem_create")
      assert.deepEqual(item.call.input, {
        path: worktreeFile,
        content: worktreeText,
      });
    else
      assert.deepEqual(item.call.input, {
        description: "提交工作副本任务改动",
        command: worktreeCommitCommand,
      });
    await page.evaluate(
      (id) => window.modera.approvals.resolve(id, true, false),
      item.id,
    );
    worktreeApprovals.push({
      name: item.call.name,
      sessionId: item.sessionId,
      runId: item.runId,
    });
  }
}

async function conversationOf(run) {
  const response = await page.evaluate(
    (id) => window.modera.conversations.get(id),
    run.target.sessionId,
  );
  assert.ok(response.ok, JSON.stringify(response));
  assert.equal(response.value.id, run.target.sessionId);
  assert.equal(response.value.run.runId, run.runId);
  return response.value;
}

async function expectNativeChat() {
  await expect(page.locator(".standard-conversation")).toBeVisible();
  await expect(page.locator(".composer-with-accessory")).toBeVisible();
  assert.ok(
    nativeSessionId,
    "Native chat assertions require the displayed conversation's session ID",
  );
  const response = await page.evaluate(
    (id) => window.modera.conversations.get(id),
    nativeSessionId,
  );
  assert.ok(response.ok, JSON.stringify(response));
  assert.equal(response.value.id, nativeSessionId);
  const roleName = response.value.delegateExecution?.roleName?.trim();
  assert.ok(
    roleName,
    "The native task conversation must retain its bound role name",
  );
  const roleBadge = page.locator(
    ".workspace .topbar .role-task-conversation-badge",
  );
  await expect(roleBadge).toBeVisible();
  await expect(roleBadge).toHaveText(`任务角色：${roleName}`);
  await expect(roleBadge).not.toContainText("定时任务触发");
  await expect(
    page.locator(
      ".task-conversation-surface, .kb-task-conversation, .kb-page, .kb-clarification",
    ),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "执行记录", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "任务对话", exact: true }),
  ).toHaveCount(0);
}

async function openTaskDetails(taskTitle) {
  await expect
    .poll(() =>
      guest(
        `!![...document.querySelectorAll('.kb-task-main')].find(node => node.textContent.includes(${JSON.stringify(taskTitle)}))`,
      ),
    )
    .toBe(true);
  await guest(
    `[...document.querySelectorAll('.kb-task-main')].find(node => node.textContent.includes(${JSON.stringify(taskTitle)})).click()`,
  );
  await expect
    .poll(() =>
      guest("document.querySelector('.kb-detail-dialog')?.textContent"),
    )
    .toContain(taskTitle);
}

try {
  await mkdir(artifacts, { recursive: true });
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, seedPath), seedText);
  // A disposable committed seed lets a host Git allocator create isolated task worktrees.
  const git = (...args) =>
    promisify(execFile)("git", args, { cwd: workspace, windowsHide: true });
  await git("init", "--initial-branch=main");
  await git("config", "user.name", "Kanban fixture");
  await git("config", "user.email", "kanban-fixture@example.invalid");
  await git("add", "--", seedPath);
  await git(
    "-c",
    "user.name=Kanban fixture",
    "-c",
    "user.email=kanban-fixture@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "Fixture seed",
  );
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  application = await launch();
  page = await application.firstWindow({ timeout: 20000 });
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForFunction(() => !!window.modera);
  await application.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [directory],
    });
  }, workspace);
  const setup = await page.evaluate(async (baseUrl) => {
    await window.modera.projects.importDirectory();
    const projects = await window.modera.projects.list();
    const profile = await window.modera.models.saveProfile({
      name: "Kanban local SSE fixture",
      protocol: "openai-chat",
      baseUrl,
      defaultModel: "kanban-fixture",
      models: ["kanban-fixture"],
      apiKey: "test-only",
    });
    await window.modera.approvals.setMode("ask");
    return { projects, profile };
  }, `http://127.0.0.1:${server.address().port}/v1`);
  const projectId = setup.projects.activeId;
  fixtureProjectId = projectId;
  assert.equal(
    setup.projects.items.find((project) => project.id === projectId).path,
    workspace,
  );
  assert.ok(setup.profile.id);
  await page.reload();
  await page.waitForFunction(() => !!window.modera);
  const plugins = await page.evaluate(
    (id) => window.modera.plugins.list(id),
    projectId,
  );
  for (const id of [
    "pal.default-agent",
    "pal.filesystem",
    "modera.subagents",
    "pal.interaction",
    "modera.kanban",
    "modera.worktree",
    "modera.workflow",
  ]) {
    const plugin = plugins.plugins.find((plugin) => plugin.manifest.id === id);
    assert.equal(
      plugin?.state,
      "active",
      JSON.stringify({
        id,
        state: plugin?.state,
        error: plugin?.error,
        issues: plugin?.issues,
      }),
    );
  }
  const newWorkbenches = await page.evaluate(async (id) => {
    const request = (pluginId) => ({
      id: pluginId,
      projectId: id,
      sessionId: "",
      locale: "zh-CN",
    });
    const workflow = await window.modera.plugins.uiRequest(
      request("modera.workflow.workbench"),
    );
    const draft = await window.modera.plugins.uiRequest({
      ...request("modera.workflow.workbench"),
      action: { id: "create", value: "调查现状；实施修复；验证结果" },
    });
    const selector = draft.children.find(
      (node) => node.type === "select" && node.action === "setModel",
    );
    if (!selector?.options[1])
      throw new Error("Workflow model selector missing");
    const selected = await window.modera.plugins.uiRequest({
      ...request("modera.workflow.workbench"),
      action: {
        id: "setModel",
        value: JSON.stringify({
          context: selector.context,
          value: selector.options[1].value,
        }),
      },
    });
    const secondStep = selected.children.filter(
      (node) => node.type === "button" && node.action === "showStep",
    )[1];
    if (!secondStep) throw new Error("Workflow second step missing");
    const editing = await window.modera.plugins.uiRequest({
      ...request("modera.workflow.workbench"),
      action: { id: "showStep", value: secondStep.value },
    });
    const kindSelector = editing.children.find(
      (node) => node.type === "select" && node.action === "setStepKind",
    );
    if (!kindSelector) throw new Error("Workflow approval selector missing");
    const approval = await window.modera.plugins.uiRequest({
      ...request("modera.workflow.workbench"),
      action: {
        id: "setStepKind",
        value: JSON.stringify({
          context: kindSelector.context,
          value: "approval",
        }),
      },
    });
    return {
      workflow,
      draft,
      selected,
      approval,
      selectedValue: selector.options[1].value,
    };
  }, projectId);
  assert.match(JSON.stringify(newWorkbenches.workflow), /\/workflow/);
  assert.match(JSON.stringify(newWorkbenches.draft), /确认并开始/);
  assert.match(
    JSON.stringify(newWorkbenches.draft),
    /插入后续步骤（原后续步骤将等待它完成）/,
  );
  assert.match(JSON.stringify(newWorkbenches.draft), /下移/);
  assert.match(JSON.stringify(newWorkbenches.draft), /本步执行模型/);
  assert.ok(
    newWorkbenches.selected.children.some(
      (node) =>
        node.type === "select" && node.value === newWorkbenches.selectedValue,
    ),
  );
  assert.match(JSON.stringify(newWorkbenches.approval), /保存确认条件/);
  await page
    .locator(".project-select")
    .filter({ hasText: "kanban-fixture" })
    .click();
  await page
    .getByRole("navigation", { name: "工作台导航" })
    .getByRole("button", { name: "工作流", exact: true })
    .click();
  await expect(
    page.locator(".plugin-workbench .plugin-frontend-surface"),
  ).toBeVisible();
  await expect
    .poll(
      async () =>
        application.evaluate(async ({ BrowserWindow }) => {
          for (const view of BrowserWindow.getAllWindows()
            .flatMap((window) => window.contentView.children)
            .filter(
              (view) =>
                view.getVisible() &&
                view.webContents?.getURL().startsWith("df-plugin-ui:"),
            )
            .map((view) => view.webContents)) {
            try {
              const state = await view.executeJavaScript(
                "window.palPlugin?.snapshot()",
              );
              if (
                state?.slot === "pal.ui.workbench" &&
                state.view.title === "工作流" &&
                state.view.data?.active
              )
                return await view.executeJavaScript(
                  "document.querySelectorAll('.step-card').length === 3 && !!document.querySelector('.graph svg path') && !!document.querySelector('.inspector textarea') && document.querySelector('.guide')?.textContent.includes('共用当前项目目录')",
                );
            } catch {
              /* Wait for the workflow frontend to load. */
            }
          }
          return false;
        }),
      { timeout: 15000 },
    )
    .toBe(true);
  const graphAction = await application.evaluate(async ({ BrowserWindow }) => {
    for (const view of BrowserWindow.getAllWindows()
      .flatMap((window) => window.contentView.children)
      .filter(
        (view) =>
          view.getVisible() &&
          view.webContents?.getURL().startsWith("df-plugin-ui:"),
      )
      .map((view) => view.webContents)) {
      try {
        const state = await view.executeJavaScript(
          "window.palPlugin?.snapshot()",
        );
        if (
          state?.slot !== "pal.ui.workbench" ||
          state.view.title !== "工作流" ||
          !state.view.data?.active
        )
          continue;
        return view.executeJavaScript(`(async () => {
          const flow = (await window.palPlugin.snapshot()).view.data.active;
          const before = flow.steps[1].dependsOn.includes(flow.steps[0].id);
          const updated = await window.palPlugin.action("toggleDependency", JSON.stringify({ flowId: flow.id, stepId: flow.steps[1].id, prerequisiteId: flow.steps[0].id }));
          return { before, after: updated.view.data.active.steps[1].dependsOn.includes(flow.steps[0].id) };
        })()`);
      } catch {
        /* Keep checking visible guests. */
      }
    }
    throw new Error("Workflow guest unavailable for action test");
  });
  assert.deepEqual(graphAction, { before: true, after: false });
  const editedInstruction = await application.evaluate(
    async ({ BrowserWindow }) => {
      for (const view of BrowserWindow.getAllWindows()
        .flatMap((window) => window.contentView.children)
        .filter(
          (view) =>
            view.getVisible() &&
            view.webContents?.getURL().startsWith("df-plugin-ui:"),
        )
        .map((view) => view.webContents)) {
        try {
          const state = await view.executeJavaScript(
            "window.palPlugin?.snapshot()",
          );
          if (
            state?.slot !== "pal.ui.workbench" ||
            state.view.title !== "工作流" ||
            !state.view.data?.active
          )
            continue;
          return view.executeJavaScript(`(async () => {
          const form = document.querySelector('.inspector form[data-edit="editStep"]');
          if (!form) throw new Error('Workflow instruction form missing');
          form.querySelector('textarea').value = '桌面端已保存的验证要求';
          form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
          for (let attempt = 0; attempt < 30; attempt++) {
            const state = await window.palPlugin.snapshot();
            if (state.view.data.active.steps.some(step => step.instruction === '桌面端已保存的验证要求')) return true;
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          return false;
        })()`);
        } catch {
          /* Keep checking visible guests. */
        }
      }
      throw new Error("Workflow guest unavailable for form submission");
    },
  );
  assert.equal(
    editedInstruction,
    true,
    "Workflow frontend form must save the edited instruction",
  );
  const workflowPng = await application.evaluate(async ({ BrowserWindow }) => {
    for (const view of BrowserWindow.getAllWindows()
      .flatMap((window) => window.contentView.children)
      .filter(
        (view) =>
          view.getVisible() &&
          view.webContents?.getURL().startsWith("df-plugin-ui:"),
      )
      .map((view) => view.webContents)) {
      try {
        const state = await view.executeJavaScript(
          "window.palPlugin?.snapshot()",
        );
        if (
          state?.slot === "pal.ui.workbench" &&
          state.view.title === "工作流" &&
          state.view.data?.active
        )
          return (await view.capturePage()).toPNG().toString("base64");
      } catch {
        /* Keep checking visible guests. */
      }
    }
    throw new Error("Workflow guest unavailable for screenshot");
  });
  await writeFile(
    join(artifacts, "workflow-graph.png"),
    Buffer.from(workflowPng, "base64"),
  );
  const workflowDeletion = await application.evaluate(
    async ({ BrowserWindow }) => {
      for (const view of BrowserWindow.getAllWindows()
        .flatMap((window) => window.contentView.children)
        .filter(
          (view) =>
            view.getVisible() &&
            view.webContents?.getURL().startsWith("df-plugin-ui:"),
        )
        .map((view) => view.webContents)) {
        try {
          const state = await view.executeJavaScript(
            "window.palPlugin?.snapshot()",
          );
          if (
            state?.slot !== "pal.ui.workbench" ||
            state.view.title !== "工作流" ||
            !state.view.data?.active
          )
            continue;
          return view.executeJavaScript(`(async () => {
          const waitFor = async selector => { for (let attempt = 0; attempt < 30; attempt++) { const node = document.querySelector(selector); if (node) return node; await new Promise(resolve => setTimeout(resolve, 100)); } throw new Error('Workflow delete control missing: ' + selector); };
          document.querySelectorAll('.step-card')[1].click();
          (await waitFor('.inspector [data-action="requestDeleteStep"]')).click();
          await waitFor('.inspector [data-action="cancelDeleteStep"]');
          const warning = document.querySelector('.inspector [role="alert"]')?.textContent ?? '';
          if (!warning.includes('1 个直接后续步骤')) throw new Error('Deletion impact was not shown');
          document.querySelector('.inspector [data-action="cancelDeleteStep"]').click();
          await waitFor('.inspector [data-action="requestDeleteStep"]');
          if ((await window.palPlugin.snapshot()).view.data.active.steps.length !== 3) throw new Error('Cancel deleted a step');
          document.querySelector('.inspector [data-action="requestDeleteStep"]').click();
          (await waitFor('.inspector [data-action="deleteStep"]')).click();
          for (let attempt = 0; attempt < 30; attempt++) {
            const flow = (await window.palPlugin.snapshot()).view.data.active;
            if (flow.steps.length === 2) return { warning, dependencies: flow.steps[1].dependsOn };
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          throw new Error('Confirmed deletion did not remove the step');
        })()`);
        } catch {
          /* Keep checking visible guests. */
        }
      }
      throw new Error("Workflow guest unavailable for deletion test");
    },
  );
  assert.deepEqual(
    workflowDeletion.dependencies,
    [],
    "Deleting the middle step must rewire its successor to no prerequisites",
  );
  for (let index = 0; index < 10; index++) {
    await page.evaluate(
      ({ projectId, index }) =>
        window.modera.plugins.uiRequest({
          id: "modera.workflow.workbench",
          projectId,
          sessionId: "",
          locale: "zh-CN",
          action: {
            id: "create",
            value: `Archive ${index}；Implement ${index}`,
          },
        }),
      { projectId, index },
    );
  }
  const olderWorkflowOpened = await application.evaluate(
    async ({ BrowserWindow }) => {
      for (const view of BrowserWindow.getAllWindows()
        .flatMap((window) => window.contentView.children)
        .filter(
          (view) =>
            view.getVisible() &&
            view.webContents?.getURL().startsWith("df-plugin-ui:"),
        )
        .map((view) => view.webContents)) {
        try {
          const state = await view.executeJavaScript(
            "window.palPlugin?.snapshot()",
          );
          if (
            state?.slot !== "pal.ui.workbench" ||
            state.view.title !== "工作流"
          )
            continue;
          return view.executeJavaScript(`(async () => {
          for (let attempt = 0; attempt < 30 && !document.querySelector('[data-action="showPage"][data-value="1"]'); attempt++) await new Promise(resolve => setTimeout(resolve, 100));
          const next = document.querySelector('[data-action="showPage"][data-value="1"]');
          if (!next) throw new Error('Workflow next-page control missing');
          next.click();
          for (let attempt = 0; attempt < 30; attempt++) {
            const old = [...document.querySelectorAll('.flow-item')].find(item => item.textContent.includes('调查现状'));
            if (old) { old.click(); break; }
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          for (let attempt = 0; attempt < 30; attempt++) {
            if (document.querySelector('.main h2')?.textContent.includes('调查现状')) return true;
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          return false;
        })()`);
        } catch {
          /* Keep checking visible guests. */
        }
      }
      throw new Error("Workflow guest unavailable for paged draft selection");
    },
  );
  assert.equal(
    olderWorkflowOpened,
    true,
    "Workflow frontend must open a saved draft beyond the first page",
  );
  const quickDraftCreated = await application.evaluate(
    async ({ BrowserWindow }) => {
      for (const view of BrowserWindow.getAllWindows()
        .flatMap((window) => window.contentView.children)
        .filter(
          (view) =>
            view.getVisible() &&
            view.webContents?.getURL().startsWith("df-plugin-ui:"),
        )
        .map((view) => view.webContents)) {
        try {
          const state = await view.executeJavaScript(
            "window.palPlugin?.snapshot()",
          );
          if (
            state?.slot !== "pal.ui.workbench" ||
            state.view.title !== "工作流"
          )
            continue;
          return view.executeJavaScript(`(async () => {
          const form = document.querySelector('form[data-create]');
          if (!form?.elements.title || !form.elements.steps) throw new Error('Named Workflow draft form missing');
          form.elements.title.value = '发布检查';
          form.elements.steps.value = '安全检查；产品检查';
          form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
          for (let attempt = 0; attempt < 40; attempt++) {
            const flow = (await window.palPlugin.snapshot()).view.data.active;
            if (flow?.title === '发布检查') return flow.steps.map(step => step.title).join('；') === '安全检查；产品检查';
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          return false;
        })()`);
        } catch {
          /* Keep checking visible guests. */
        }
      }
      throw new Error("Workflow guest unavailable for named draft form");
    },
  );
  assert.equal(
    quickDraftCreated,
    true,
    "Workflow quick draft must preserve its separate name and steps",
  );
  const approvalFlow = await page.evaluate(async (projectId) => {
    const request = (action) =>
      window.modera.plugins.uiRequest({
        id: "modera.workflow.workbench",
        projectId,
        sessionId: "",
        locale: "zh-CN",
        action,
      });
    const created = await window.modera.plugins.uiRequest({
      id: "modera.workflow.workbench",
      projectId,
      sessionId: "",
      locale: "zh-CN",
    });
    const flow = created.data.active;
    if (!flow || flow.steps.length !== 2)
      throw new Error("Parallel approval draft missing");
    for (const step of flow.steps)
      await request({
        id: "setStepKind",
        value: JSON.stringify({
          context: JSON.stringify({ flowId: flow.id, stepId: step.id }),
          value: "approval",
        }),
      });
    await request({
      id: "toggleDependency",
      value: JSON.stringify({
        flowId: flow.id,
        stepId: flow.steps[1].id,
        prerequisiteId: flow.steps[0].id,
      }),
    });
    await request({ id: "start", value: flow.id });
    return { id: flow.id, first: flow.steps[0].id, second: flow.steps[1].id };
  }, projectId);
  await expect
    .poll(
      async () =>
        (
          await page.evaluate(
            (projectId) =>
              window.modera.plugins.uiRequest({
                id: "modera.workflow.workbench",
                projectId,
                sessionId: "",
                locale: "zh-CN",
              }),
            projectId,
          )
        ).data.active?.state,
    )
    .toBe("paused");
  const parallelApproval = await application.evaluate(
    async ({ BrowserWindow }, flow) => {
      for (const view of BrowserWindow.getAllWindows()
        .flatMap((window) => window.contentView.children)
        .filter(
          (view) =>
            view.getVisible() &&
            view.webContents?.getURL().startsWith("df-plugin-ui:"),
        )
        .map((view) => view.webContents)) {
        try {
          const state = await view.executeJavaScript(
            "window.palPlugin?.snapshot()",
          );
          if (
            state?.slot !== "pal.ui.workbench" ||
            state.view.title !== "工作流"
          )
            continue;
          return view.executeJavaScript(`(async () => {
          const flow = ${JSON.stringify(flow)};
          for (let attempt = 0; attempt < 40; attempt++) {
            if ((await window.palPlugin.snapshot()).view.data.active?.id === flow.id && document.querySelector('[data-select-step="' + flow.second + '"]')) break;
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          document.querySelector('[data-select-step="' + flow.second + '"]')?.click();
          const secondButton = document.querySelector('.inspector [data-action="approveStep"]');
          if (!secondButton || !secondButton.textContent.includes('产品检查')) throw new Error('Second approval button is not bound to its step');
          secondButton.click();
          for (let attempt = 0; attempt < 40; attempt++) {
            const current = (await window.palPlugin.snapshot()).view.data.active;
            if (current?.steps.find(step => step.id === flow.second)?.state === 'completed') {
              if (current.state !== 'paused' || current.steps.find(step => step.id === flow.first)?.state !== 'awaitingApproval') throw new Error('First approval changed when second was confirmed');
              return true;
            }
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          return false;
        })()`);
        } catch {
          /* Keep checking visible guests. */
        }
      }
      throw new Error("Workflow guest unavailable for parallel approvals");
    },
    approvalFlow,
  );
  assert.equal(
    parallelApproval,
    true,
    "Second Workflow approval must leave the first waiting",
  );
  const approvalPng = await application.evaluate(async ({ BrowserWindow }) => {
    for (const view of BrowserWindow.getAllWindows()
      .flatMap((window) => window.contentView.children)
      .filter(
        (view) =>
          view.getVisible() &&
          view.webContents?.getURL().startsWith("df-plugin-ui:"),
      )
      .map((view) => view.webContents)) {
      try {
        const state = await view.executeJavaScript(
          "window.palPlugin?.snapshot()",
        );
        if (
          state?.slot === "pal.ui.workbench" &&
          state.view.title === "工作流" &&
          state.view.data?.active?.id
        )
          return (await view.capturePage()).toPNG().toString("base64");
      } catch {
        /* Keep checking visible guests. */
      }
    }
    throw new Error("Workflow guest unavailable for approval screenshot");
  });
  await writeFile(
    join(artifacts, "workflow-parallel-approval-desktop.png"),
    Buffer.from(approvalPng, "base64"),
  );
  const firstApprovalFinished = await application.evaluate(
    async ({ BrowserWindow }, flow) => {
      for (const view of BrowserWindow.getAllWindows()
        .flatMap((window) => window.contentView.children)
        .filter(
          (view) =>
            view.getVisible() &&
            view.webContents?.getURL().startsWith("df-plugin-ui:"),
        )
        .map((view) => view.webContents)) {
        try {
          const state = await view.executeJavaScript(
            "window.palPlugin?.snapshot()",
          );
          if (
            state?.slot !== "pal.ui.workbench" ||
            state.view.title !== "工作流"
          )
            continue;
          return view.executeJavaScript(`(async () => {
          const flow = ${JSON.stringify(flow)};
          document.querySelector('[data-select-step="' + flow.first + '"]')?.click();
          const firstButton = document.querySelector('.inspector [data-action="approveStep"]');
          if (!firstButton || !firstButton.textContent.includes('安全检查')) throw new Error('First approval button is not bound to its step');
          firstButton.click();
          for (let attempt = 0; attempt < 40; attempt++) {
            if ((await window.palPlugin.snapshot()).view.data.active?.state === 'completed') return true;
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          return false;
        })()`);
        } catch {
          /* Keep checking visible guests. */
        }
      }
      throw new Error("Workflow guest unavailable for first approval");
    },
    approvalFlow,
  );
  assert.equal(
    firstApprovalFinished,
    true,
    "Workflow must finish after both approvals",
  );
  const nativeWorkflowId = await page.evaluate(async (projectId) => {
    const request = (action) =>
      window.modera.plugins.uiRequest({
        id: "modera.workflow.workbench",
        projectId,
        sessionId: "",
        locale: "zh-CN",
        action,
      });
    const created = await request({
      id: "create",
      value: JSON.stringify({
        title: "Native parallel delivery",
        steps: "wf-alpha-task；wf-beta-task；wf-join-task",
      }),
    });
    const flow = created.data.active;
    if (!flow || flow.steps.length !== 3)
      throw new Error("Native Workflow draft missing");
    await request({
      id: "toggleDependency",
      value: JSON.stringify({
        flowId: flow.id,
        stepId: flow.steps[1].id,
        prerequisiteId: flow.steps[0].id,
      }),
    });
    await request({
      id: "toggleDependency",
      value: JSON.stringify({
        flowId: flow.id,
        stepId: flow.steps[2].id,
        prerequisiteId: flow.steps[0].id,
      }),
    });
    await request({ id: "start", value: flow.id });
    return flow.id;
  }, projectId);
  const workflowView = () =>
    page.evaluate(
      (projectId) =>
        window.modera.plugins.uiRequest({
          id: "modera.workflow.workbench",
          projectId,
          sessionId: "",
          locale: "zh-CN",
        }),
      projectId,
    );
  await expect
    .poll(
      async () => {
        assert.deepEqual(serverErrors, []);
        const flow = (await workflowView()).data.active;
        return flow?.id === nativeWorkflowId ? flow.state : "other";
      },
      { timeout: 60000 },
    )
    .toBe("completed");
  const nativeWorkflow = (await workflowView()).data.active;
  assert.deepEqual(
    nativeWorkflow.steps.map((step) => step.state),
    ["completed", "completed", "completed"],
  );
  assert.deepEqual(workflowRequests.map((item) => item.kind).sort(), [
    "alpha",
    "beta",
    "join",
  ]);
  assert.deepEqual(
    nativeWorkflow.steps.slice(0, 2).map((step) => step.handoff),
    ["WF_ALPHA_DONE", "WF_BETA_DONE"],
  );
  assert.ok(
    nativeWorkflow.steps[0].result.includes("WF_ALPHA_REPORT") &&
      !nativeWorkflow.steps[0].result.includes("<handoff>"),
  );
  for (const step of nativeWorkflow.steps) {
    assert.ok(
      step.target?.sessionId && step.runId,
      `Native Workflow step ${step.title} must keep its session and run`,
    );
    const conversation = await page.evaluate(
      (id) => window.modera.conversations.get(id),
      step.target.sessionId,
    );
    assert.ok(conversation.ok, JSON.stringify(conversation));
    assert.equal(conversation.value.scheduledSource.owner, "modera.workflow");
    assert.equal(conversation.value.run.runId, step.runId);
    assert.equal(conversation.value.run.status, "completed");
  }
  assert.match(nativeWorkflow.steps[2].result, /WF_JOIN_DONE/);
  const workflowNativePng = await application.evaluate(
    async ({ BrowserWindow }) => {
      for (const view of BrowserWindow.getAllWindows()
        .flatMap((window) => window.contentView.children)
        .filter(
          (view) =>
            view.getVisible() &&
            view.webContents?.getURL().startsWith("df-plugin-ui:"),
        )
        .map((view) => view.webContents)) {
        try {
          const state = await view.executeJavaScript(
            "window.palPlugin?.snapshot()",
          );
          if (
            state?.slot === "pal.ui.workbench" &&
            state.view.title === "工作流" &&
            state.view.data?.active?.state === "completed"
          )
            return (await view.capturePage()).toPNG().toString("base64");
        } catch {
          /* Keep checking visible guests. */
        }
      }
      throw new Error(
        "Workflow guest unavailable for completed native graph screenshot",
      );
    },
  );
  await writeFile(
    join(artifacts, "workflow-native-parallel-desktop.png"),
    Buffer.from(workflowNativePng, "base64"),
  );
  assert.ok(
    manifest.tools.some((tool) => tool.id === "kanban_report"),
    "Use the main Kanban plugin's report tool",
  );
  await openBoard();
  assert.equal((await snapshot()).projectId, projectId);
  assert.equal((await snapshot()).executionAvailable, true);
  assert.equal(
    (await snapshot()).isolatedWorkspaces,
    true,
    "Committed Git projects should offer isolated task workspaces",
  );
  const selection = {
    profileId: setup.profile.id,
    model: "kanban-fixture",
    reasoningEffort: "medium",
  };
  await action("settings", {
    ...(await snapshot()).settings,
    selection,
    autoExecute: true,
    autoReview: true,
    maxConcurrent: 1,
  });
  assert.equal((await snapshot()).settings.maxConcurrent, 1);
  await action("create", {
    title,
    description: `Read ${seedPath}, then create ${outputPath} containing ${outputText.trim()} and verify by reading it. Ask me to confirm the output and files to preserve first.`,
    status: "todo",
    automatic: true,
  });
  const taskId = (await snapshot()).tasks.find(
    (task) => task.title === title,
  ).id;
  await expect
    .poll(
      async () => {
        assert.deepEqual(serverErrors, []);
        const task = (await snapshot()).tasks.find(
          (task) => task.id === taskId,
        );
        await approveFixtureTools(task);
        return task.runs.find((run) => run.id === task.activeRunId)
          ?.waitingForInput;
      },
      { timeout: 30000 },
    )
    .toBe(true);
  const waiting = (await snapshot()).tasks.find((task) => task.id === taskId);
  assert.equal(
    waiting.status,
    "in_progress",
    "Native input waiting must retain the live task state",
  );
  assert.equal(
    waiting.runs.length,
    1,
    "No execution while the native question awaits an answer",
  );
  const waitingRun = waiting.runs[0];
  assert.equal(waiting.activeRunId, waitingRun.id);
  assert.equal(waitingRun.state, "running");
  assert.ok(waitingRun.runId && waitingRun.target.sessionId);
  assert.ok(
    !waitingRun.awaitingReport,
    "A pending native question is distinct from a missing task report",
  );
  assert.equal(
    requests.length,
    2,
    "Read the seed, ask once, and stop model requests until the user answers",
  );
  assert.equal(questionCalls, 1);
  assert.deepEqual(finalResponses, {
    analysis: 0,
    execution: 0,
    review: 0,
    blocked: 0,
  });
  assert.deepEqual(
    reportCalls,
    [],
    "No analysis report before the user answers",
  );
  await openTaskDetails(title);
  await expect
    .poll(() => guest("document.querySelector('.kb-run-notice')?.textContent"))
    .toContain("等待你的回复");
  await capture("waiting-board");
  await guest(
    "[...document.querySelectorAll('.kb-run-notice button')].find(button => button.textContent.trim() === '打开任务对话').click()",
  );
  nativeSessionId = waitingRun.target.sessionId;
  await expectNativeChat();
  await expect(page.locator(".standard-conversation")).toContainText(
    "Investigate",
  );
  await expect(page.locator(".standard-conversation")).toContainText(title);
  await expect(page.locator(".standard-conversation")).toContainText(
    analysisMessage,
  );
  const questionForm = page.locator(".standard-conversation .mu-agent-choice");
  await expect(questionForm).toBeVisible();
  await expect(page.locator(".standard-conversation")).toContainText(
    clarificationQuestion,
  );
  await expect(questionForm.locator("fieldset")).toHaveAttribute(
    "aria-label",
    clarificationQuestion,
  );
  const activityToggle = page.locator(".mu-agent-activity-toggle").last();
  await expect(activityToggle).toBeDisabled();
  await expect(activityToggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".mu-agent-tool-approval")).toHaveCount(0);
  await expect(
    questionForm.getByRole("button", { name: "提交回答" }),
  ).toBeDisabled();
  const waitingConversation = await conversationOf(waitingRun);
  assert.equal(waitingConversation.run.status, "running");
  assert.equal(waitingConversation.toolExecution.runId, waitingRun.runId);
  const pendingQuestion =
    waitingConversation.toolExecution.assistant.toolCalls.find(
      (call) => call.name === "ask_user_question",
    );
  assert.equal(pendingQuestion.id, "kanban-analysis-question");
  assert.deepEqual(pendingQuestion.input, { question: clarificationQuestion });
  await capture("awaiting-native-answer", true);
  await questionForm
    .getByRole("textbox", { name: "补充回答" })
    .fill(clarificationAnswer);
  await expect(
    questionForm.getByRole("button", { name: "提交回答" }),
  ).toBeEnabled();
  await questionForm.getByRole("button", { name: "提交回答" }).click();
  await expect
    .poll(async () => {
      assert.deepEqual(serverErrors, []);
      const conversation = await conversationOf(waitingRun);
      return conversation.messages.some(
        (message) =>
          message.role === "tool" && message.toolCallId === pendingQuestion.id,
      );
    })
    .toBe(true);
  await expect
    .poll(
      async () =>
        (await snapshot()).tasks.find((task) => task.id === taskId).runs[0]
          .waitingForInput === true,
    )
    .toBe(false);
  await expect
    .poll(
      async () => {
        assert.deepEqual(serverErrors, [], "Local SSE fixture errors");
        const board = await snapshot(),
          task = board.tasks.find((task) => task.id === taskId);
        assert.ok(!board.error, board.error);
        assert.notEqual(task.status, "blocked", JSON.stringify(task));
        await approveFixtureTools(task);
        return task.runs
          .filter((run) => run.state === "completed")
          .map((run) => run.phase);
      },
      { timeout: 60000, intervals: [100, 200, 500] },
    )
    .toEqual(["analysis", "execution", "review"]);
  const reviewed = (await snapshot()).tasks.find((task) => task.id === taskId);
  assert.equal(
    reviewed.status,
    "in_review",
    "Agent review must await human acceptance",
  );
  assert.equal(reviewed.activeRunId, undefined);
  assert.equal(reviewed.analysis.goal, analysisReport.goal);
  assert.equal(reviewed.analysis.scope, analysisReport.scope);
  assert.deepEqual(
    reviewed.analysis.acceptanceCriteria,
    analysisReport.acceptanceCriteria,
  );
  assert.deepEqual(reviewed.analysis.subtasks, analysisReport.subtasks);
  assert.deepEqual(reviewed.acceptanceCriteria, [criterion]);
  assert.deepEqual(
    reviewed.runs.map((run) => run.roleId),
    ["explorer", "worker", "reviewer"],
  );
  assert.equal(reviewed.runs[0].id, waitingRun.id);
  assert.equal(
    reviewed.runs[0].runId,
    waitingRun.runId,
    "Native answer resumes the original run",
  );
  assert.equal(
    reviewed.runs[0].target.sessionId,
    waitingRun.target.sessionId,
    "Native answer stays in the original conversation",
  );
  assert.deepEqual(finalResponses, {
    analysis: 1,
    execution: 1,
    review: 1,
    blocked: 0,
  });
  assert.equal(questionCalls, 1);
  assert.deepEqual(
    reportCalls.map((call) => call.input),
    [analysisReport, deliveryReport, reviewReport],
  );
  assert.deepEqual(
    approvals.map((item) => item.name),
    [
      "filesystem_read",
      "kanban_report",
      "filesystem_create",
      "filesystem_read",
      "kanban_report",
      "filesystem_read",
      "kanban_report",
    ],
  );
  assert.equal(
    new Set(reviewed.runs.map((run) => run.target.sessionId)).size,
    3,
  );
  assert.deepEqual(reviewed.runs[1].evidence, deliveryReport.evidence);
  assert.deepEqual(reviewed.runs[1].artifacts, deliveryReport.artifacts);
  assert.equal(reviewed.runs[1].verdict, "ready_for_review");
  assert.deepEqual(reviewed.runs[2].evidence, reviewReport.evidence);
  assert.equal(reviewed.runs[2].verdict, "passed");
  await expectNativeChat();
  await expect(page.locator(".standard-conversation")).toContainText(
    "Requirement confirmed",
  );
  await expect(
    page.locator(".mu-agent-choice button[type=submit]"),
  ).toHaveCount(0);
  await capture("native-answer-resolved", true);
  await openBoard();
  const conversations = [];
  for (const run of reviewed.runs) {
    const conversation = await conversationOf(run);
    assert.equal(conversation.run.status, "completed");
    assert.equal(conversation.run.runId, run.runId);
    assert.equal(conversation.scheduledSource.owner, manifest.id);
    assert.equal(conversation.scheduledSource.taskId, taskId);
    assert.equal(conversation.scheduledSource.projectId, projectId);
    assert.equal(
      conversation.scheduledSource.workbenchId,
      "modera.kanban.workbench",
    );
    assert.deepEqual(run.target.selection, selection);
    assert.ok(
      run.reportSubmittedAt >= run.startedAt,
      "Persist explicit report submission time",
    );
    assert.ok(!run.awaitingReport && !run.waitingForInput);
    assert.deepEqual(conversation.delegateExecution.selection, selection);
    const role = (await snapshot()).catalog.roles.find(
      (role) => role.id === run.roleId,
    );
    assert.equal(
      conversation.delegateExecution.prompt,
      role.prompt,
      "Persist the assigned role policy",
    );
    const reportCall = conversation.messages
      .flatMap((message) => message.toolCalls ?? [])
      .find((call) => call.name === "kanban_report");
    const expectedReport = {
      analysis: analysisReport,
      execution: deliveryReport,
      review: reviewReport,
    }[run.phase];
    assert.deepEqual(reportCall.input, expectedReport);
    const reportResult = conversation.messages.find(
      (message) =>
        message.role === "tool" && message.toolCallId === reportCall.id,
    );
    assert.ok(reportResult, "Persist the real report tool result");
    assert.equal(
      reportResult.toolProvenance.owner,
      manifest.id,
      "The main plugin owns the report tool",
    );
    assert.equal(
      conversation.messages
        .filter(
          (message) =>
            message.role === "assistant" && !message.toolCalls?.length,
        )
        .at(-1).content,
      finalMessages[run.phase],
    );
    conversations.push(conversation);
    await guest(
      `window.palPlugin.openConversation(${JSON.stringify(run.target.sessionId)})`,
    );
    nativeSessionId = run.target.sessionId;
    await expectNativeChat();
    await openBoard();
  }
  const answeredQuestion = conversations[0].messages.find(
    (message) =>
      message.role === "tool" && message.toolCallId === pendingQuestion.id,
  );
  assert.deepEqual(JSON.parse(answeredQuestion.content).answers, [
    clarificationAnswer,
  ]);
  assert.equal(answeredQuestion.toolProvenance.owner, "pal.interaction");
  const isolated = conversations.map(
    (conversation) => conversation.scheduledSource.workspace?.path,
  );
  if (isolated.some(Boolean)) {
    assert.ok(
      isolated.every(Boolean),
      "All phases must use the same isolated task workspace",
    );
    assert.equal(new Set(isolated).size, 1);
    assert.notEqual(isolated[0], workspace);
    await assert.rejects(readFile(join(workspace, outputPath)), {
      code: "ENOENT",
    });
  }
  const deliveryWorkspace = isolated[1] ?? workspace;
  const actualFileContent = await readFile(
    join(deliveryWorkspace, outputPath),
    "utf8",
  );
  assert.equal(actualFileContent, outputText);
  assert.equal(await readFile(join(workspace, seedPath), "utf8"), seedText);
  await openTaskDetails(title);
  await expect
    .poll(() => guest("document.querySelector('.kb-detail')?.textContent"))
    .toContain("验收通过");
  await capture("awaiting-acceptance");
  await guest(
    "[...document.querySelectorAll('.kb-review-actions button')].find(button => button.textContent.trim() === '验收通过').click()",
  );
  await expect
    .poll(
      async () =>
        (await snapshot()).tasks.find((task) => task.id === taskId).status,
    )
    .toBe("done");
  const accepted = (await snapshot()).tasks.find((task) => task.id === taskId);
  assert.ok(accepted.activity.some((item) => item.kind === "accepted"));
  await guest(
    "[...document.querySelectorAll('.kb-detail [role=tab]')].find(tab => tab.textContent.trim().startsWith('执行')).click()",
  );
  await expect
    .poll(() => guest("document.querySelector('.kb-runs')?.textContent"))
    .toContain(reviewReport.summary);
  await capture("accepted");

  await action("create", {
    title: blockedTitle,
    description:
      "Read README.md and investigate the required external specification. Report the missing specification as a blocker without modifying any files.",
    status: "todo",
    automatic: true,
  });
  const blockedTaskId = (await snapshot()).tasks.find(
    (task) => task.title === blockedTitle,
  ).id;
  await expect
    .poll(
      async () => {
        assert.deepEqual(serverErrors, []);
        const task = (await snapshot()).tasks.find(
          (task) => task.id === blockedTaskId,
        );
        await approveFixtureTools(task);
        return (
          task.status === "blocked" &&
          !task.activeRunId &&
          task.runs.every((run) => run.state === "completed")
        );
      },
      { timeout: 30000 },
    )
    .toBe(true);
  const blockedTask = (await snapshot()).tasks.find(
    (task) => task.id === blockedTaskId,
  );
  assert.equal(blockedTask.blockReason, blockedReason);
  assert.equal(
    blockedTask.runs.length,
    1,
    "A blocked report must prevent follow-up runs",
  );
  assert.equal(blockedTask.runs[0].phase, "analysis");
  assert.equal(blockedTask.runs[0].verdict, "blocked");
  assert.equal(blockedTask.runs[0].summary, blockedReason);
  assert.ok(
    blockedTask.runs[0].reportSubmittedAt >= blockedTask.runs[0].startedAt,
  );
  assert.deepEqual(blockedTask.runs[0].target.selection, selection);
  const blockedConversation = await conversationOf(blockedTask.runs[0]);
  assert.equal(blockedConversation.run.status, "completed");
  assert.equal(blockedConversation.scheduledSource.owner, manifest.id);
  assert.equal(blockedConversation.scheduledSource.taskId, blockedTaskId);
  assert.deepEqual(blockedConversation.delegateExecution.selection, selection);
  const blockedCall = blockedConversation.messages
    .flatMap((message) => message.toolCalls ?? [])
    .find((call) => call.name === "kanban_report");
  assert.deepEqual(blockedCall.input, blockedReport);
  assert.equal(
    blockedConversation.messages.find(
      (message) =>
        message.role === "tool" && message.toolCallId === blockedCall.id,
    ).toolProvenance.owner,
    manifest.id,
  );
  conversations.push(blockedConversation);
  assert.deepEqual(
    reportCalls.map((call) => call.input),
    [analysisReport, deliveryReport, reviewReport, blockedReport],
  );
  assert.deepEqual(finalResponses, {
    analysis: 1,
    execution: 1,
    review: 1,
    blocked: 1,
  });
  await guest(
    `window.palPlugin.openConversation(${JSON.stringify(blockedTask.runs[0].target.sessionId)})`,
  );
  nativeSessionId = blockedTask.runs[0].target.sessionId;
  await expectNativeChat();
  await expect(page.locator(".standard-conversation")).toContainText(
    "Investigate",
  );
  await expect(page.locator(".standard-conversation")).toContainText(
    blockedTitle,
  );
  await expect(page.locator(".standard-conversation")).toContainText(
    "Requirement blocked",
  );
  await expect(page.locator(".standard-conversation")).toContainText(
    blockedReason,
  );
  await capture("blocked-native-chat", true);
  await openBoard();
  await openTaskDetails(blockedTitle);
  await expect
    .poll(() => guest("document.querySelector('.kb-detail')?.textContent"))
    .toContain(blockedReason);
  await capture("blocked-board");

  await action("create", {
    title: recoveryTitle,
    description:
      "Investigate README.md without changing files. Record the read-only acceptance criterion when the report is requested.",
    status: "todo",
    automatic: false,
  });
  const recoveryTask = (await snapshot()).tasks.find(
    (task) => task.title === recoveryTitle,
  );
  await action("analyze", {
    id: recoveryTask.id,
    revision: recoveryTask.revision,
  });
  await expect
    .poll(
      async () => {
        assert.deepEqual(serverErrors, []);
        const task = (await snapshot()).tasks.find(
          (task) => task.id === recoveryTask.id,
        );
        await approveFixtureTools(task);
        return task.runs.find((run) => run.id === task.activeRunId)
          ?.awaitingReport;
      },
      { timeout: 30000 },
    )
    .toBe(true);
  const awaitingReport = (await snapshot()).tasks.find(
    (task) => task.id === recoveryTask.id,
  );
  const recoveryRun = awaitingReport.runs[0];
  assert.equal(awaitingReport.runs.length, 1);
  assert.equal(awaitingReport.activeRunId, recoveryRun.id);
  assert.equal(
    awaitingReport.status,
    "in_progress",
    "A plain final summary cannot advance the task",
  );
  assert.equal(awaitingReport.analysis, undefined);
  assert.equal(
    recoveryRun.state,
    "completed",
    "The host turn ended, but its business report is still missing",
  );
  assert.equal(recoveryRun.reportSubmittedAt, undefined);
  assert.equal(recoveryRun.finishedAt, undefined);
  assert.ok(
    !recoveryRun.waitingForInput,
    "Missing-report waiting is distinct from native question waiting",
  );
  assert.deepEqual(recoveryFinalResponses, { unreported: 1, reported: 0 });
  assert.equal(reportCalls.length, 4);
  const unreportedConversation = await conversationOf(recoveryRun);
  assert.equal(unreportedConversation.run.status, "completed");
  await guest(
    `window.palPlugin.openConversation(${JSON.stringify(recoveryRun.target.sessionId)})`,
  );
  nativeSessionId = recoveryRun.target.sessionId;
  await expectNativeChat();
  await expect(page.locator(".standard-conversation")).toContainText(
    "Investigation complete",
  );
  await expect(
    page.locator(".mu-agent-choice button[type=submit]"),
  ).toHaveCount(0);
  await capture("awaiting-report-native-chat", true);
  const composer = page.getByRole("textbox", { name: "消息", exact: true });
  await expect(composer).toBeEditable();
  await composer.fill(recoveryFollowUp);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect
    .poll(
      async () => {
        assert.deepEqual(serverErrors, []);
        const task = (await snapshot()).tasks.find(
          (task) => task.id === recoveryTask.id,
        );
        const active = task.runs.find((run) => run.id === task.activeRunId);
        if (active) {
          const response = await page.evaluate(
            (id) => window.modera.conversations.get(id),
            recoveryRun.target.sessionId,
          );
          assert.ok(response.ok, JSON.stringify(response));
          assert.equal(active.target.sessionId, response.value.id);
          // The approval can arrive before the board's polling adopts the new host run.
          if (
            active.runId === recoveryRun.runId ||
            active.runId !== response.value.run?.runId
          )
            return false;
          await approveFixtureTools(task);
        }
        return !task.activeRunId && task.analysis?.goal === recoveryReport.goal;
      },
      { timeout: 30000 },
    )
    .toBe(true);
  const reportRecoveredTask = (await snapshot()).tasks.find(
    (task) => task.id === recoveryTask.id,
  );
  assert.equal(reportRecoveredTask.status, "todo");
  assert.equal(
    reportRecoveredTask.runs.length,
    1,
    "A composer follow-up resolves the existing missing-report attempt",
  );
  const reportRecoveredRun = reportRecoveredTask.runs[0];
  assert.equal(reportRecoveredRun.id, recoveryRun.id);
  assert.equal(
    reportRecoveredRun.target.sessionId,
    recoveryRun.target.sessionId,
  );
  assert.notEqual(
    reportRecoveredRun.runId,
    recoveryRun.runId,
    "An ordinary follow-up gets a new host run in the same conversation",
  );
  assert.equal(reportRecoveredRun.roleId, recoveryRun.roleId);
  assert.deepEqual(reportRecoveredRun.target.selection, selection);
  assert.equal(reportRecoveredRun.state, "completed");
  assert.ok(
    reportRecoveredRun.finishedAt >= reportRecoveredRun.reportSubmittedAt,
  );
  assert.ok(
    !reportRecoveredRun.awaitingReport && !reportRecoveredRun.waitingForInput,
  );
  assert.equal(reportRecoveredTask.analysis.scope, recoveryReport.scope);
  assert.deepEqual(
    reportRecoveredTask.acceptanceCriteria,
    recoveryReport.acceptanceCriteria,
  );
  const recoveryConversation = await conversationOf(reportRecoveredRun);
  assert.equal(recoveryConversation.run.status, "completed");
  assert.deepEqual(
    recoveryConversation.scheduledSource,
    unreportedConversation.scheduledSource,
  );
  assert.deepEqual(
    recoveryConversation.delegateExecution,
    unreportedConversation.delegateExecution,
  );
  assert.ok(
    recoveryConversation.messages.some(
      (message) =>
        message.role === "user" && message.content === recoveryFollowUp,
    ),
  );
  const recoveryCall = recoveryConversation.messages
    .flatMap((message) => message.toolCalls ?? [])
    .find((call) => call.name === "kanban_report");
  assert.deepEqual(recoveryCall.input, recoveryReport);
  assert.equal(
    recoveryConversation.messages.find(
      (message) =>
        message.role === "tool" && message.toolCallId === recoveryCall.id,
    ).toolProvenance.owner,
    manifest.id,
  );
  conversations.push(recoveryConversation);
  assert.deepEqual(recoveryFinalResponses, { unreported: 1, reported: 1 });
  assert.deepEqual(
    reportCalls.map((call) => call.input),
    [
      analysisReport,
      deliveryReport,
      reviewReport,
      blockedReport,
      recoveryReport,
    ],
  );
  await expect(page.locator(".standard-conversation")).toContainText(
    recoveryFollowUp,
  );
  await expect(page.locator(".standard-conversation")).toContainText(
    "Analysis recorded",
  );
  await capture("report-recovered-native-chat", true);

  await closeApplication();
  application = await launch();
  page = await application.firstWindow({ timeout: 20000 });
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => errors.push(error.message));
  await openBoard();
  await action("refresh");
  const recovered = await snapshot();
  assert.equal(recovered.projectId, projectId);
  assert.deepEqual(recovered.settings.selection, selection);
  assert.equal(recovered.settings.autoReview, true);
  const persistedTasks = JSON.parse(
    JSON.stringify([accepted, blockedTask, reportRecoveredTask]),
  );
  for (const expected of persistedTasks) {
    assert.deepEqual(
      recovered.tasks.find((task) => task.id === expected.id),
      expected,
    );
  }
  for (const conversation of conversations) {
    const stored = await page.evaluate(
      (id) => window.modera.conversations.get(id),
      conversation.id,
    );
    assert.ok(stored.ok);
    assert.equal(stored.value.run.status, "completed");
    assert.equal(stored.value.run.runId, conversation.run.runId);
    assert.deepEqual(
      stored.value.scheduledSource,
      conversation.scheduledSource,
    );
    assert.deepEqual(
      stored.value.delegateExecution,
      conversation.delegateExecution,
    );
    assert.deepEqual(stored.value.messages, conversation.messages);
  }
  assert.equal(
    await readFile(join(deliveryWorkspace, outputPath), "utf8"),
    outputText,
  );
  await openTaskDetails(title);
  await guest(
    "[...document.querySelectorAll('.kb-detail [role=tab]')].find(tab => tab.textContent.trim().startsWith('执行')).click()",
  );
  await expect
    .poll(() => guest("document.querySelector('.kb-runs')?.textContent"))
    .toContain(reviewReport.summary);
  await capture("restarted");
  await guest(
    `window.palPlugin.openConversation(${JSON.stringify(waitingRun.target.sessionId)})`,
  );
  nativeSessionId = waitingRun.target.sessionId;
  await expectNativeChat();
  await expect(page.locator(".standard-conversation")).toContainText(
    "Requirement confirmed",
  );
  await expect(
    page.locator(".mu-agent-choice button[type=submit]"),
  ).toHaveCount(0);
  await capture("restarted-native-chat", true);

  assert.deepEqual(serverErrors, []);
  assert.deepEqual(finalResponses, {
    analysis: 1,
    execution: 1,
    review: 1,
    blocked: 1,
  });
  assert.equal(questionCalls, 1);
  assert.deepEqual(recoveryFinalResponses, { unreported: 1, reported: 1 });
  assert.deepEqual(
    approvals.map((item) => item.name),
    [
      "filesystem_read",
      "kanban_report",
      "filesystem_create",
      "filesystem_read",
      "kanban_report",
      "filesystem_read",
      "kanban_report",
      "filesystem_read",
      "kanban_report",
      "filesystem_read",
      "kanban_report",
    ],
  );
  const actualFileArtifact = join(artifacts, "kanban-result.txt");
  await writeFile(actualFileArtifact, actualFileContent);
  const screenshotNames = [
    "waiting-board",
    "awaiting-native-answer",
    "native-answer-resolved",
    "awaiting-acceptance",
    "accepted",
    "blocked-native-chat",
    "blocked-board",
    "awaiting-report-native-chat",
    "report-recovered-native-chat",
    "restarted",
    "restarted-native-chat",
  ]
    .flatMap((name) => [name + ".png", name + "-desktop.png"])
    .concat(
      "workflow-graph.png",
      "workflow-parallel-approval-desktop.png",
      "workflow-native-parallel-desktop.png",
    );
  const report = {
    status: "passed",
    projectId,
    taskId,
    blockedTaskId,
    counts: {
      tasks: recovered.tasks.length,
      completedRuns:
        accepted.runs.length +
        blockedTask.runs.length +
        reportRecoveredTask.runs.length,
      conversations: conversations.length,
      modelRequests: requests.length,
      approvals: approvals.length,
      nativeQuestions: questionCalls,
      taskReports: reportCalls.length,
      workspaceCreates: approvals.filter(
        (item) => item.name === "filesystem_create",
      ).length,
      workspaceReads: approvals.filter(
        (item) => item.name === "filesystem_read",
      ).length,
      screenshots: screenshotNames.length,
    },
    phaseCompletions: finalResponses,
    recoveryCompletions: recoveryFinalResponses,
    nativeQuestion: {
      question: clarificationQuestion,
      answer: clarificationAnswer,
      toolCallId: pendingQuestion.id,
      sessionId: waitingRun.target.sessionId,
      runId: waitingRun.runId,
      resumedSameRun: true,
    },
    reportCalls,
    blocked: {
      taskId: blockedTaskId,
      runId: blockedTask.runs[0].runId,
      summary: blockedReason,
    },
    reportRecovery: {
      taskId: recoveryTask.id,
      sessionId: recoveryRun.target.sessionId,
      previousRunId: recoveryRun.runId,
      runId: reportRecoveredRun.runId,
      attemptId: reportRecoveredRun.id,
      followUp: recoveryFollowUp,
    },
    workflowApprovals: {
      flowId: approvalFlow.id,
      firstStepId: approvalFlow.first,
      secondStepId: approvalFlow.second,
      secondConfirmedBeforeFirst: true,
      completed: firstApprovalFinished,
    },
    workflowNativeParallel: {
      flowId: nativeWorkflowId,
      steps: nativeWorkflow.steps.map((step) => ({
        title: step.title,
        sessionId: step.target.sessionId,
        runId: step.runId,
        result: step.result,
      })),
      modelRequests: workflowRequests.length,
    },
    phases: accepted.runs.map((run) => ({
      phase: run.phase,
      state: run.state,
      roleId: run.roleId,
      runId: run.runId,
      sessionId: run.target.sessionId,
      verdict: run.verdict,
      evidence: run.evidence ?? [],
      artifacts: run.artifacts ?? [],
    })),
    approvals,
    deliveryWorkspace,
    isolatedWorkspace: !!isolated[1],
    actualFile: {
      path: outputPath,
      artifactPath: actualFileArtifact,
      content: actualFileContent,
      sha256: createHash("sha256").update(actualFileContent).digest("hex"),
      verifiedAfterRestart: true,
    },
    screenshots: screenshotNames.map((name) => join(artifacts, name)),
  };
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(report, null, 2),
  );
  console.log(
    "Kanban result:",
    JSON.stringify(report.counts),
    join(artifacts, "result.json"),
  );
  console.log(
    "Kanban desktop passed: normal chat, native question and same-run resume, workspace approvals, report tools and missing-report composer recovery, human acceptance, restart persistence and screenshots.",
  );
} catch (error) {
  await mkdir(artifacts, { recursive: true });
  if (page && !page.isClosed())
    console.error(
      "Native chat/board layout:",
      JSON.stringify(
        await page.evaluate(() => {
          const node = document.querySelector(
            ".standard-conversation, .plugin-workbench .plugin-frontend-surface",
          );
          if (!node) return [];
          const rect = node.getBoundingClientRect(),
            ancestors = [];
          for (let parent = node; parent; parent = parent.parentElement) {
            const bounds = parent.getBoundingClientRect(),
              style = getComputedStyle(parent);
            ancestors.push({
              className: parent.className,
              rect: bounds.toJSON(),
              overflow: style.overflow,
            });
          }
          return {
            width: innerWidth,
            height: innerHeight,
            ancestors,
            points: [
              [rect.x + 10, rect.y + 10],
              [rect.right - 10, rect.bottom - 10],
              [rect.x + rect.width / 2, rect.y + rect.height / 2],
            ].map(([x, y]) => document.elementFromPoint(x, y)?.className),
          };
        }),
        null,
        2,
      ),
    );
  const failureBoard =
    guestId && application ? await snapshot().catch(() => null) : null;
  await writeFile(
    join(artifacts, "failure.json"),
    JSON.stringify(
      {
        error: error.stack ?? String(error),
        serverErrors,
        errors,
        approvals,
        finalResponses,
        recoveryFinalResponses,
        questionCalls,
        reportCalls,
        board: failureBoard,
        requests,
      },
      null,
      2,
    ),
  );
  if (page && !page.isClosed())
    await page
      .screenshot({ path: join(artifacts, "failure-desktop.png") })
      .catch(() => {});
  if (guestId && application) {
    await capture("failure").catch(() => {});
    console.error("Kanban failure board:", failureBoard);
  }
  throw error;
} finally {
  await closeApplication();
  server.closeAllConnections();
  if (server.listening) await new Promise((done) => server.close(done));
  await rm(data, { recursive: true, force: true });
}
