import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createPortProbe } from "node:net";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { _electron, expect } from "@playwright/test";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { nativeContributionCall, workbenchPage } from "./native-services.mjs";

const desktop = fileURLToPath(new URL("../../", import.meta.url));
const evidence = join(
  desktop,
  "artifacts/desktop",
  `agent-orchestration-${Date.now()}`,
);
const pluginDirectory =
  process.env.YOMNI_ORCHESTRATION_QA_PLUGINS ?? (await prepareBundledPlugins());
const configuration = join(evidence, "default.yml");
const instances = new Map();
const models = [];
const summary = { checks: [], screenshots: [] };
const modelName = "orchestration-fixture";
const coordinatorProof = "Worker evidence from coordinator.";
const receiverProof = "Worker evidence from receiver: BLUE-17.";
const gateResolution = "Use the acceptance report template.";
const combinedProof =
  "Combined review received both reports and the selected template.";
await mkdir(evidence, { recursive: true });
await writeFile(
  configuration,
  (await readFile(join(desktop, "config/default.yml"), "utf8")).replace(
    "yomni.user-accounts: { enabled: true }",
    "yomni.user-accounts: { enabled: false }",
  ),
);

async function listen(server) {
  await new Promise((resolve, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  return server.address().port;
}

async function modelServer(name) {
  const server = createServer(async (request, response) => {
    if (request.url === "/v1/models") {
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ data: [{ id: modelName }] }));
      return;
    }
    if (request.url !== "/v1/chat/completions")
      return void response.writeHead(404).end();
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const prompt = JSON.stringify(
      payload.messages?.findLast((entry) => entry.role === "user")?.content ??
        "",
    );
    let delta = {
      content: prompt.includes("PROOF-TASK")
        ? `Worker evidence from ${name}.`
        : "QA coordinator ready.",
    };
    let finish = "stop";
    if (name === "receiver" && prompt.includes("PROOF-TASK")) {
      const asked = payload.messages.some(
        (entry) =>
          entry.role === "tool" && entry.tool_call_id === "remote-question",
      );
      if (asked) delta = { content: "Awaiting the coordinator's decision." };
      else {
        delta = {
          tool_calls: [
            {
              index: 0,
              id: "remote-question",
              type: "function",
              function: {
                name: "agent_worker_event",
                arguments: JSON.stringify({
                  type: "ask",
                  body: "Which fixture revision should I use?",
                }),
              },
            },
          ],
        };
        finish = "tool_calls";
      }
    } else if (name === "receiver" && prompt.includes("BLUE-17")) {
      delta = { content: receiverProof };
    } else if (
      name === "coordinator" &&
      prompt.includes("PROOF-TASK: Combined review")
    ) {
      delta = {
        content: [coordinatorProof, receiverProof, gateResolution].every(
          (proof) => prompt.includes(proof),
        )
          ? combinedProof
          : "The assigned review is missing its dependency reports or selected template.",
      };
    }
    const completion = {
      id: "fixture",
      model: modelName,
      choices: [{ index: 0, delta, finish_reason: finish }],
    };
    response
      .writeHead(200, { "content-type": "text/event-stream" })
      .end(`data: ${JSON.stringify(completion)}\n\ndata: [DONE]\n\n`);
  });
  models.push(server);
  return `http://127.0.0.1:${await listen(server)}/v1`;
}

async function launch(name, modelBase) {
  const profile = join(evidence, name);
  await mkdir(profile, { recursive: true });
  const bootstrap = join(profile, "bootstrap.mjs");
  await writeFile(
    bootstrap,
    `import { app } from 'electron';\napp.setPath('userData', ${JSON.stringify(profile)});\nawait import(${JSON.stringify(pathToFileURL(join(desktop, "out/main/index.js")).href)});\n`,
  );
  const env = {
    ...process.env,
    YOMNI_DATA_DIR: profile,
    YOMNI_DEFAULT_CONFIG: configuration,
    YOMNI_PLUGINS_DIR: pluginDirectory,
    YOMNI_TRUSTED_CORE_PLUGINS_DIR: pluginDirectory,
    ELECTRON_RENDERER_URL: "",
  };
  for (const key of [
    "ELECTRON_RUN_AS_NODE",
    "YOMNI_DEV_BRIDGE_DIR",
    "YOMNI_CONFIG",
  ])
    delete env[key];
  const app = await _electron.launch({
    args: [bootstrap],
    env,
    cwd: desktop,
    timeout: 60000,
  });
  const instance = { app, logs: [], name };
  instances.set(name, instance);
  for (const stream of [app.process().stdout, app.process().stderr]) {
    stream?.on("data", (chunk) => {
      const line = String(chunk);
      instance.logs.push(line);
      if (
        /Worker launch did not return|reconciliation failed|activation issues/i.test(
          line,
        )
      )
        console.log(name, line.trim());
    });
  }
  const page = await workbenchPage(app);
  instance.page = page;
  page.setDefaultTimeout(18000);
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await page.reload();
  const workspaceCall = (alias, method, args) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      args,
    );
  if (modelBase) {
    const workspace = join(evidence, `${name}-workspace`);
    const displayName = `Orchestration ${name}`;
    await mkdir(workspace, { recursive: true });
    await workspaceCall("projectOperations", "importDirectory", {
      path: workspace,
      displayName,
    });
    const projects = await workspaceCall("projects", "list", {});
    const project = projects.items.find((item) => item.name === displayName);
    assert.ok(project);
    await workspaceCall("projectOperations", "select", { id: project.id });
    const connection = await workspaceCall("modelOperations", "save", {
      name: "Orchestration model fixture",
      protocol: "openai-chat",
      baseUrl: modelBase,
      apiKey: "fixture",
      defaultModel: modelName,
      models: [modelName],
      enabled: true,
    });
    await workspaceCall("modelOperations", "setDefault", {
      selection: {
        profileId: connection.id,
        model: modelName,
        reasoningEffort: "none",
      },
    });
    await page.reload();
    const chooser = page
      .getByRole("button", { name: "Choose an assistant or team", exact: true })
      .first();
    await chooser.click();
    await page.getByText("研发团队", { exact: true }).last().click();
    const composer = page.locator(".composer textarea:visible").first();
    await composer.fill("Prepare the orchestration acceptance session.");
    await composer.press("Enter");
    await expect(
      page.getByText("QA coordinator ready.", { exact: false }).last(),
    ).toBeVisible({ timeout: 60000 });
  }
  await openBoard(instance);
  return instance;
}

async function openBoard(instance) {
  const { page, app } = instance;
  function findBoard() {
    return app
      .context()
      .pages()
      .find(
        (p) =>
          p.url().startsWith("yomni-plugin-ui:") &&
          p.url().includes("orchestration.html"),
      );
  }
  if (!findBoard())
    await page
      .getByRole("button", {
        name: /^(Orchestration|任务编排)$/i,
      })
      .first()
      .click();
  await expect.poll(() => Boolean(findBoard()), { timeout: 30000 }).toBe(true);
  instance.board = findBoard();
  await instance.board.waitForFunction(() => !!globalThis.yomniPlugin?.command);
  await expect
    .poll(
      () =>
        command(instance, "read")
          .then((s) => Boolean(s.sessionId))
          .catch(() => false),
      { timeout: 20000 },
    )
    .toBe(true);
}

function command(instance, command, input = {}) {
  return instance.board.evaluate(
    ({ command, input }) =>
      globalThis.yomniPlugin.command.execute(
        `yomni.agents.orchestration.${command}`,
        input,
      ),
    { command, input },
  );
}
const mutate = (instance, input) => command(instance, "mutate", input);

async function capture(instance, filename) {
  await instance.board.screenshot({
    path: join(evidence, filename),
    animations: "disabled",
  });
  summary.screenshots.push(filename);
}

try {
  console.log(evidence);
  const coordinator = await launch(
    "coordinator",
    await modelServer("coordinator"),
  );
  const receiver = await launch("receiver", await modelServer("receiver"));
  const availablePort = createPortProbe();
  const port = await listen(availablePort);
  await new Promise((resolve) => availablePort.close(resolve));
  const invited = await command(receiver, "pairing", {
    type: "invite",
    host: "127.0.0.1",
    port,
    name: "Coordinator",
  });
  const connected = await command(coordinator, "pairing", {
    type: "connect",
    name: "Receiver",
    invitation: invited.invitation,
  });
  assert.equal(connected.peers.length, 1);
  const peer = connected.peers[0];
  assert.ok(peer.roles.some((role) => role.id === "reviewer"));
  summary.checks.push(
    "Two isolated desktops paired via loopback TLS and discovered the receiver's team.",
  );

  const runId = (
    await mutate(coordinator, { type: "createRun", title: "Parallel review" })
  ).runs.at(-1).id;
  async function add(title, target, deps = []) {
    const state = await mutate(coordinator, {
      type: "createTask",
      runId,
      title,
      spec: `PROOF-TASK: ${title}`,
      target,
      deps,
    });
    return state.tasks.find((task) => task.title === title).id;
  }
  const localTarget = {
    kind: "local",
    mode: "chat",
    worktree: "current",
    roleId: "reviewer",
  };
  const local = await add("Local review", localTarget);
  const remote = await add("Remote review", {
    ...localTarget,
    kind: "peer",
    peerId: peer.id,
  });
  const joinTask = await add("Combined review", localTarget, [local, remote]);
  const gated = await mutate(coordinator, {
    type: "openGate",
    taskId: joinTask,
    question: "Which report template should I use?",
  });
  await mutate(coordinator, {
    type: "resolveGate",
    gateId: gated.gates.find((gate) => gate.taskId === joinTask).id,
    resolution: gateResolution,
  });
  await Promise.all(
    [local, remote].map((taskId) =>
      mutate(coordinator, { type: "start", taskId }),
    ),
  );
  let inbound;
  await expect
    .poll(
      async () => {
        inbound = (await command(receiver, "read")).tasks.find(
          (task) => task.title === "Remote review",
        );
        return inbound?.status;
      },
      { timeout: 60000 },
    )
    .toBe("ready");
  assert.equal(inbound.currentDispatchId, undefined);
  const waiting = await command(coordinator, "read");
  assert.equal(
    waiting.tasks.find((task) => task.id === joinTask).status,
    "pending",
  );
  summary.checks.push(
    "Inbound work waited for receiver acceptance. The downstream join remained pending.",
  );
  await receiver.board.getByRole("button", { name: /Remote review/ }).click();
  const accept = receiver.board.getByRole("button", {
    name: /^(Accept and start|Start task)$/,
  });
  await expect(accept).toBeEnabled();
  await capture(receiver, "receiver-before-start.png");
  await accept.click();
  await expect(
    receiver.board.locator(".orch-record").filter({ hasText: "Attempt 1" }),
  ).toContainText("Waiting for input", { timeout: 45000 });
  await expect(
    coordinator.board.getByRole("button", { name: /Remote review/ }),
  ).toContainText("Waiting for input", { timeout: 45000 });
  await capture(receiver, "receiver-waiting-for-input.png");
  await receiver.board
    .getByRole("button", { name: "Open execution", exact: true })
    .first()
    .click();
  await expect(
    receiver.page.getByText(/PROOF-TASK: Remote review/).last(),
  ).toBeVisible({ timeout: 20000 });
  await expect(
    receiver.page.getByRole("button", {
      name: /^(Allow|Allow once|Approve once)$/,
    }),
  ).toBeVisible();
  await receiver.page.screenshot({
    path: join(evidence, "remote-worker.png"),
    animations: "disabled",
  });
  summary.screenshots.push("remote-worker.png");
  let question;
  await expect
    .poll(
      async () => {
        const approval = receiver.page.getByRole("button", {
          name: /^(Allow|Allow once|Approve once)$/,
        });
        if ((await approval.count()) === 1 && (await approval.isVisible())) {
          await expect(
            receiver.page
              .getByText(/Report to coordinator|agent_worker_event/)
              .last(),
          ).toBeVisible();
          await approval.click();
        }
        question = (await command(coordinator, "read")).messages.find(
          (row) => row.kind === "question" && row.taskId === remote,
        );
        return question?.body;
      },
      { timeout: 60000 },
    )
    .toBe("Which fixture revision should I use?");
  await mutate(coordinator, {
    type: "answer",
    messageId: question.id,
    body: "Use BLUE-17.",
  });

  await expect
    .poll(
      async () =>
        (await command(coordinator, "read")).tasks.find(
          (task) => task.id === joinTask,
        )?.status,
      { timeout: 90000 },
    )
    .toBe("completed");
  const completed = await command(coordinator, "read");
  const localReport = completed.messages.filter(
    (row) => row.kind === "report" && row.taskId === local,
  );
  const remoteReport = completed.messages.filter(
    (row) => row.kind === "report" && row.taskId === remote,
  );
  assert.equal(localReport.length, 1);
  assert.equal(remoteReport.length, 1);
  assert.ok(localReport[0].body.includes(coordinatorProof));
  assert.ok(remoteReport[0].body.includes(receiverProof));
  const joinReports = completed.messages.filter(
    (row) => row.kind === "report" && row.taskId === joinTask,
  );
  assert.equal(joinReports.length, 1);
  assert.ok(joinReports[0].body.includes(combinedProof), joinReports[0].body);
  assert.ok(
    completed.messages.find((item) => item.id === question.id)?.answeredBy,
  );
  assert.ok(
    completed.messages.find((item) => item.replyTo === question.id)
      ?.deliveredAt,
  );
  assert.equal(completed.dispatches.length, 3);
  await expect(
    coordinator.board.locator('.orch-task-list [data-status="completed"]'),
  ).toHaveCount(3);
  await capture(coordinator, "coordinator-completed.png");
  await coordinator.board
    .getByRole("button", { name: "Dependency graph" })
    .click();
  await expect(
    coordinator.board.getByText("Combined review", { exact: true }),
  ).toBeVisible();
  await capture(coordinator, "coordinator-dependencies.png");
  summary.checks.push(
    "Both task boards showed Waiting for input while the worker's ordinary tool approval was pending.",
    "Opened the worker from its execution details, approved its question once and received the answer in the same worker.",
    "The downstream worker's model request contained the decision and both prerequisite reports. It completed once.",
  );

  await coordinator.app.close();
  instances.delete("coordinator");
  const reopened = await launch("coordinator");
  const restored = await command(reopened, "read");
  assert.deepEqual(restored.tasks, completed.tasks);
  assert.deepEqual(
    restored.dispatches.map((item) => item.id),
    completed.dispatches.map((item) => item.id),
  );
  assert.equal(
    restored.messages.filter((item) => item.kind === "report").length,
    3,
  );
  summary.checks.push(
    "Restart restored the task graph, dispatch identities and one report per worker.",
  );
  summary.passed = true;
} catch (error) {
  summary.error = error.stack;
  for (const [name, instance] of instances) {
    if (instance.page)
      await instance.page
        .screenshot({ path: join(evidence, `${name}-failure.png`) })
        .catch(() => {});
    if (instance.board)
      await capture(instance, `${name}-board-failure.png`).catch(() => {});
  }
  throw error;
} finally {
  for (const [name, instance] of instances) {
    await instance.app.close().catch(() => {});
    await writeFile(join(evidence, `${name}.log`), instance.logs.join(""));
  }
  for (const server of models) {
    server.closeAllConnections();
    server.close();
  }
  await writeFile(
    join(evidence, "result.json"),
    JSON.stringify(summary, null, 2),
  );
}
