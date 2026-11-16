import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { _electron as electron, expect } from "@playwright/test";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";

const host = resolve(import.meta.dirname, "../..");
process.chdir(host);
const require = createRequire(join(host, "package.json"));
const data = await mkdtemp(join(tmpdir(), "yomni-workflow-workbench-"));
const oldWorkflowPath = join(
  data,
  "data/plugins/storage/yomni.workflow/workflows.json",
);
const oldWorkflowData = JSON.stringify({
  version: 1,
  flows: [{ id: "old-run" }],
  tasks: [],
  modes: { old: true },
});
await mkdir(join(data, "data/plugins/storage/yomni.workflow"), {
  recursive: true,
});
await writeFile(oldWorkflowPath, oldWorkflowData);
const artifacts = join(host, "artifacts/workflow-workbench");
await mkdir(artifacts, { recursive: true });
const bundled = await prepareBundledPlugins([
  "yomni.workflow",
  "yomni.default-agent",
  "yomni.agents",
]);
const requests = [];
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  if (request.url?.endsWith("/chat/completions")) {
    requests.push(JSON.parse(body));
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      `data: ${JSON.stringify({ choices: [{ delta: { content: "<handoff>Selected reviewer completed the workflow task.</handoff>" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
    );
  } else {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ data: [{ id: "workflow-fixture" }] }));
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let app, page;
const errors = [];
const cliLog = join(data, "cli-requests.jsonl");
const cliTurns = async () => {
  const source = await readFile(cliLog, "utf8").catch((error) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  return source.trim() ? source.trim().split("\n").map(JSON.parse) : [];
};
try {
  const env = {
    ...process.env,
    YOMNI_TEST_DATA: data,
    YOMNI_DATA_DIR: data,
    YOMNI_PLUGINS_DIR: bundled,
    YOMNI_TRUSTED_CORE_PLUGINS_DIR: bundled,
    ELECTRON_RENDERER_URL: "",
    YOMNI_TEST_CLI_REQUESTS: cliLog,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({
    executablePath: require("electron"),
    cwd: host,
    args: ["--disable-gpu", join(host, "tests/desktop/bootstrap.mjs")],
    env,
  });
  page = await app.firstWindow();
  await page.waitForFunction(() => !!window.yomni);
  const account = await page.evaluate(() => window.yomni.userAccounts.session());
  if (account.setupRequired)
    await page.evaluate(() =>
      window.yomni.userAccounts.setup({
        username: "workflow-test",
        displayName: "Workflow test",
        password: "isolated-workflow-test-2026",
      }),
    );
  await expect
    .poll(
      async () => {
        for (const window of app.windows()) {
          if (
            await window
              .locator(".workspace")
              .isVisible()
              .catch(() => false)
          ) {
            page = window;
            return true;
          }
        }
        return false;
      },
      { timeout: 60000 },
    )
    .toBe(true);
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => errors.push(error.message));
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  await page.evaluate(async (baseUrl) => {
    localStorage.setItem("yomni.locale", "en");
    localStorage.setItem("yomni.theme", JSON.stringify({ mode: "light" }));
    await window.yomni.models.saveProfile({
      name: "Workflow fixture",
      protocol: "openai-chat",
      baseUrl,
      models: [
        "workflow-fixture",
        "workflow-none",
        "workflow-default",
        "workflow-max",
      ],
      defaultModel: "workflow-fixture",
      modelConfigurations: {
        "workflow-fixture": {
          reasoningEfforts: ["high", "medium"],
          defaultReasoningEffort: "high",
        },
        "workflow-none": {
          reasoningEfforts: ["none"],
          defaultReasoningEffort: "none",
        },
        "workflow-default": {
          reasoningEfforts: ["default"],
          defaultReasoningEffort: "default",
        },
        "workflow-max": {
          reasoningEfforts: ["max"],
          defaultReasoningEffort: "max",
        },
      },
    });
    for (const id of ["yomni.workflow", "yomni.default-agent", "yomni.agents"]) {
      const ticket = await window.yomni.plugins.prepareEnable(id, true);
      if (!ticket.ok) throw Error(JSON.stringify(ticket));
      const enabled = await window.yomni.plugins.setEnabled(
        id,
        true,
        ticket.value.token,
      );
      if (!enabled.ok) throw Error(JSON.stringify(enabled));
    }
  }, baseUrl);
  await page.evaluate(
    async (executable) => {
      const connection = await window.yomni.connections.save({
        name: "Workflow CLI fixture",
        adapterId: "codex",
        executable,
        authentication: "cli",
        enabled: true,
        models: ["workflow-cli-a", "workflow-cli-b"],
      });
      await window.yomni.connections.inspect(connection.id);
    },
    join(host, "tests/fixtures/workflow-cli-rpc.mjs"),
  );
  await page.reload();
  await expect(page.locator(".workspace")).toBeVisible();
  const open = async (label = "Workflows") => {
    await page
      .getByRole("navigation", { name: /Workbench navigation|工作台导航/ })
      .getByRole("button", { name: label, exact: true })
      .click();
    await expect(page.locator(".yomni-wf-workbench")).toBeVisible();
  };
  const snapshot = () =>
    page.evaluate(() =>
      window.yomni.plugins.uiRequest({
        id: "yomni.workflow.workbench",
        projectId: "default",
        sessionId: "",
        locale: "en",
      }),
    );
  const capture = async (name) => {
    await page.mouse.move(50, 42);
    await page.waitForTimeout(400);
    await page.screenshot({
      path: join(artifacts, `${name}.png`),
      animations: "disabled",
    });
  };
  // Exercise the real independent settings page, not only the store/schema fixtures.
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent("yomni.open-settings", {
        detail: { pluginId: "yomni.agents" },
      }),
    ),
  );
  let settings;
  await expect
    .poll(
      () => {
        settings = app
          .context()
          .pages()
          .find(
            (candidate) =>
              candidate.url().startsWith("yomni-plugin-ui://") &&
              candidate.url().includes("settings.html"),
          );
        return !!settings;
      },
      { timeout: 30000 },
    )
    .toBe(true);
  settings.setDefaultTimeout(15000);
  settings.on("pageerror", (error) => errors.push(error.message));
  for (const [model, effort] of [
    ["workflow-default", "default"],
    ["workflow-max", "max"],
    ["workflow-default", "default"],
  ]) {
    await settings.getByRole("button", { name: /实现规划师/ }).click();
    const chooser = settings.getByRole("combobox", { name: /^(Model|模型)$/ });
    await chooser.fill(model);
    await settings.getByRole("option", { name: model, exact: true }).click();
    await settings
      .getByRole("button", { name: "保存更改", exact: true })
      .click();
    await expect(settings.getByRole("status")).toHaveText(
      "已保存，将在新会话中生效",
    );
    const savedRole = await settings.evaluate(() =>
      yomniPlugin.command.execute("yomni.agents.settings.read", {}),
    );
    assert.equal(
      savedRole.rows.find((row) => row.id === "planner").selection
        .reasoningEffort,
      effort,
    );
    await settings.reload();
    await settings.getByRole("button", { name: /实现规划师/ }).click();
    await expect(
      settings.getByRole("combobox", { name: /^(Reasoning effort|推理强度)$/ }),
    ).toContainText(
      effort === "default" ? /Model default|模型默认/ : /Maximum|最高/,
    );
    await settings.screenshot({
      path: join(artifacts, `desktop-agent-${effort}-settings.png`),
      animations: "disabled",
    });
    await settings
      .getByRole("button", { name: "智能体与团队", exact: true })
      .click();
  }
  await page.reload();
  await expect(page.locator(".workspace")).toBeVisible();
  const descriptors = await page.evaluate(() =>
    window.yomni.plugins.uiList("default", ""),
  );
  assert(!descriptors.some((item) => item.id === "yomni.workflow.panel"));
  assert(
    descriptors.some(
      (item) =>
        item.id === "yomni.workflow.workbench" &&
        item.slot === "yomni.ui.workbench",
    ),
  );
  await open();
  await capture("desktop-empty-light");
  await page.getByRole("button", { name: "New workflow", exact: true }).focus();
  await page.keyboard.press("Enter");
  await page
    .getByLabel("Workflow name", { exact: true })
    .fill("Selected reviewer workflow");
  await expect(page.locator(".react-flow__node")).toHaveCount(0);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(
    page.locator('.react-flow__node[data-id="manual-trigger"]'),
  ).toBeVisible();
  const workbenchBounds = await page.locator(".yomni-wf-workbench").boundingBox();
  const canvasBounds = await page.locator(".yomni-wf-fill").boundingBox();
  assert(
    Math.abs(canvasBounds.width - workbenchBounds.width) < 4,
    "Canvas must fill the desktop workbench width",
  );
  assert(
    canvasBounds.height >= workbenchBounds.height - 60,
    "Only the compact toolbar may take space above the canvas",
  );
  await page.locator('.react-flow__node[data-id="manual-trigger"]').click();
  await expect(page.getByLabel("Trigger", { exact: true })).toContainText(
    "Manual execution",
  );
  await expect(
    page.getByRole("button", { name: "Delete node", exact: true }),
  ).toHaveCount(0);
  await page.locator('.react-flow__node[data-id="task-1"]').click();
  await page.getByRole("combobox", { name: "Agent", exact: true }).click();
  await capture("desktop-agent-picker-light");
  await page.getByRole("option", { name: "代码审查员", exact: true }).click();
  await page.getByRole("combobox", { name: "Node model", exact: true }).click();
  await page
    .getByRole("option", { name: "workflow-none", exact: true })
    .click();
  await expect(
    page.getByRole("combobox", { name: "Node reasoning effort", exact: true }),
  ).toContainText(/none/i);
  await page
    .getByLabel("Prompt", { exact: true })
    .fill("Review this isolated fixture and return a brief handoff.");
  await capture("desktop-editor-light");
  await page
    .getByRole("button", { name: "Save workflow", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Run workflow", exact: true }),
  ).toBeEnabled();
  const saved = (await snapshot()).data.workflows[0];
  assert.equal(saved.selection.reasoningEffort, "high");
  assert(saved.graph.nodes.find((node) => node.kind === "agent").executor);
  assert.equal(
    saved.graph.nodes.filter((node) => node.kind === "trigger").length,
    1,
  );
  await page.getByRole("button", { name: "Run workflow", exact: true }).click();
  await expect
    .poll(async () => (await snapshot()).data.flows[0]?.status, {
      timeout: 30000,
    })
    .toBe("completed");
  assert.equal(requests.length, 1);
  assert(
    JSON.stringify(requests[0].messages).includes("审查用户指定的代码"),
    "The selected provider's reviewer instructions reach the real model pipeline",
  );
  const first = (await snapshot()).data.flows[0];
  assert.equal(first.nodes["task-1"].target.selection.reasoningEffort, "none");
  assert.equal(requests[0].model, "workflow-none");
  assert.equal(
    Object.values(first.nodes).filter((node) => node.sessionId).length,
    1,
  );
  await page.locator('.react-flow__node[data-id="task-1"]').click();
  await capture("desktop-run-light");
  await page
    .getByRole("button", { name: "Open conversation", exact: true })
    .click();
  await expect(
    page
      .getByText("Selected reviewer completed the workflow task.", {
        exact: true,
      })
      .first(),
  ).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Open.*Workflow node/ }).click();
  await expect(page.locator(".yomni-wf-side-panel")).toBeVisible();
  await capture("desktop-executor-source-canvas");
  await open();
  await page.reload();
  await expect(page.locator(".workspace")).toBeVisible();
  await open();
  await page
    .locator(".yomni-wf-definition-grid")
    .getByRole("button", { name: "Selected reviewer workflow", exact: true })
    .click();
  await page.locator('.react-flow__node[data-id="task-1"]').click();
  await expect(
    page.getByRole("combobox", { name: "Agent", exact: true }),
  ).toHaveAttribute("placeholder", "代码审查员");
  await page.getByRole("button", { name: "Run workflow", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await snapshot()).data.flows.filter(
          (flow) => flow.status === "completed",
        ).length,
      { timeout: 30000 },
    )
    .toBe(2);
  const second = (await snapshot()).data.flows.find(
    (flow) => flow.id !== first.id,
  );
  assert.notEqual(
    second.nodes["task-1"].sessionId,
    first.nodes["task-1"].sessionId,
  );
  await page
    .getByRole("button", { name: "Back to workflow", exact: true })
    .click();
  await page.locator('.react-flow__node[data-id="task-1"]').click();
  await page.getByRole("combobox", { name: "Agent", exact: true }).click();
  await page.getByRole("option", { name: "实现规划师", exact: true }).click();
  await page
    .getByRole("button", { name: "Save workflow", exact: true })
    .click();
  await page.getByRole("button", { name: "Run workflow", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await snapshot()).data.flows.filter(
          (flow) => flow.status === "completed",
        ).length,
      { timeout: 30000 },
    )
    .toBe(3);
  const third = (await snapshot()).data.flows.find(
    (flow) => flow.id !== first.id && flow.id !== second.id,
  );
  const bound = await page.evaluate(
    (id) => window.yomni.conversations.get(id),
    third.nodes["task-1"].sessionId,
  );
  assert(bound.ok && bound.value);
  assert.equal(
    bound.value.executionBinding.execution.selection.reasoningEffort,
    "default",
  );
  assert.equal(
    bound.value.executionBinding.execution.selection.model,
    "workflow-default",
  );
  assert.equal(requests[2].model, "workflow-default");
  await page
    .getByRole("button", { name: "Back to workflow", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Back to workflows", exact: true })
    .click();
  await capture("desktop-list-light");
  await page
    .getByRole("button", {
      name: "Selected reviewer workflow actions",
      exact: true,
    })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "Edit workflow", exact: true }),
  ).toBeVisible();
  await capture("desktop-menu-light");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("menuitem", { name: "Edit workflow", exact: true }),
  ).toHaveCount(0);
  await page.evaluate(() => {
    localStorage.setItem("yomni.theme", JSON.stringify({ mode: "dark" }));
    localStorage.setItem("yomni.locale", "zh-CN");
  });
  await page.reload();
  await expect(page.locator(".workspace")).toBeVisible();
  await open("工作流");
  await expect(page.locator(".yomni-wf-workbench")).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await capture("desktop-list-dark");
  await page
    .locator(".yomni-wf-definition-grid")
    .getByRole("button", { name: "Selected reviewer workflow", exact: true })
    .click();
  await page.locator('.react-flow__node[data-id="task-1"]').click();
  await expect(page.getByLabel("提示词", { exact: true })).toHaveValue(
    "Review this isolated fixture and return a brief handoff.",
  );
  await capture("desktop-editor-dark");
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((window) => window.isVisible())
      ?.setSize(780, 840),
  );
  await page.waitForFunction(() => innerWidth <= 800);
  await capture("desktop-editor-dark-narrow");
  const overflow = await page
    .locator(".yomni-wf-workbench")
    .evaluate((root) => root.scrollWidth - root.clientWidth);
  assert(overflow <= 1, `Workflow workbench overflows by ${overflow}px`);

  // A private stdio fixture exercises the production CLI adapter and request path.
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((window) => window.isVisible())
      ?.setSize(1400, 900),
  );
  await page.evaluate(() => {
    localStorage.setItem("yomni.locale", "en");
    localStorage.setItem("yomni.theme", JSON.stringify({ mode: "light" }));
  });
  await page.reload();
  await expect(page.locator(".workspace")).toBeVisible();
  await open();
  await page.getByRole("button", { name: "New workflow", exact: true }).click();
  const cliWorkflowName = "Native CLI reasoning workflow";
  await page.getByLabel("Workflow name", { exact: true }).fill(cliWorkflowName);
  await expect(page.locator(".react-flow__node")).toHaveCount(0);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  const choose = async (label, name) => {
    if (
      !(await page.getByRole("combobox", { name: label, exact: true }).count())
    )
      await page
        .locator(
          `.react-flow__node[data-id="${label.startsWith("Workflow") ? "manual-trigger" : "task-1"}"]`,
        )
        .click();
    await page.getByRole("combobox", { name: label, exact: true }).click();
    await page
      .getByRole("option", { name, exact: typeof name === "string" })
      .click();
  };
  await choose("Workflow model configuration", "Workflow CLI fixture");
  await choose("Workflow reasoning effort", "low");
  await page.locator('.react-flow__node[data-id="task-1"]').click();
  await page
    .getByLabel("Prompt", { exact: true })
    .fill("Report the chosen CLI reasoning setting.");
  await choose("Node model", "workflow-cli-b");
  await choose("Node reasoning effort", "xhigh");
  const saveReopenRun = async (expectedModel, expectedEffort, name) => {
    await page
      .getByRole("button", { name: "Save workflow", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Run workflow", exact: true }),
    ).toBeEnabled();
    const definition = (await snapshot()).data.workflows.find(
      (item) => item.title === cliWorkflowName,
    );
    assert(definition);
    await page.reload();
    await expect(page.locator(".workspace")).toBeVisible();
    await open();
    await page
      .locator(".yomni-wf-definition-grid")
      .getByRole("button", { name: cliWorkflowName, exact: true })
      .click();
    await page.locator('.react-flow__node[data-id="task-1"]').click();
    await capture(`desktop-cli-${name}-reopened`);
    if (name === "max") {
      await page
        .getByRole("combobox", { name: "Node reasoning effort", exact: true })
        .click();
      await capture("desktop-cli-native-options");
      await page.keyboard.press("Escape");
    }
    const count = (await cliTurns()).length;
    await page
      .getByRole("button", { name: "Run workflow", exact: true })
      .click();
    await expect
      .poll(async () => (await cliTurns()).length, { timeout: 30000 })
      .toBe(count + 1);
    await expect
      .poll(
        async () => {
          const flows = (await snapshot()).data.flows.filter(
            (item) => item.taskId === definition.id,
          );
          return flows.some((item) => item.status === "running")
            ? "running"
            : flows[0]?.status;
        },
        { timeout: 30000 },
      )
      .toBe("completed");
    const turns = await cliTurns();
    assert.equal(turns.length, count + 1);
    assert.equal(turns.at(-1).model, expectedModel);
    assert.equal(turns.at(-1).effort, expectedEffort);
    if (expectedEffort === undefined)
      assert(!Object.hasOwn(turns.at(-1), "effort"));
    await page
      .getByRole("button", { name: "Back to workflow", exact: true })
      .click();
    await page.locator('.react-flow__node[data-id="task-1"]').click();
    return definition;
  };
  const switched = await saveReopenRun(
    "workflow-cli-b",
    "xhigh",
    "model-switch",
  );
  assert.equal(switched.selection.cliReasoning, "low");
  assert.equal(
    switched.graph.nodes.find((node) => node.id === "task-1").cliReasoning,
    "xhigh",
  );

  await choose("Node model", "Use workflow model");
  await choose("Node reasoning effort", /^Use workflow effort/);
  await choose("Workflow reasoning effort", "default");
  const defaultSaved = await saveReopenRun(
    "workflow-cli-a",
    "default",
    "default",
  );
  assert.equal(defaultSaved.selection.cliReasoning, "default");

  await choose("Node reasoning effort", "max");
  const maxSaved = await saveReopenRun("workflow-cli-a", "max", "max");
  assert.equal(
    maxSaved.graph.nodes.find((node) => node.id === "task-1").cliReasoning,
    "max",
  );

  await choose("Node reasoning effort", /Follow CLI/);
  const followSaved = await saveReopenRun(
    "workflow-cli-a",
    undefined,
    "follow",
  );
  assert.equal(
    followSaved.graph.nodes.find((node) => node.id === "task-1").cliReasoning,
    "",
  );

  await choose("Node reasoning effort", "native:auto");
  await saveReopenRun("workflow-cli-a", "native:auto", "custom-id");

  await choose("Node reasoning effort", /^Use workflow effort/);
  await choose("Workflow model", "workflow-cli-b");
  const cleared = await saveReopenRun(
    "workflow-cli-b",
    undefined,
    "incompatible-switch",
  );
  assert.equal(cleared.selection.cliReasoning, undefined);

  await choose("Workflow model configuration", "Workflow fixture");
  await choose("Workflow model", "workflow-fixture");
  await page
    .getByRole("button", { name: "Save workflow", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Run workflow", exact: true }),
  ).toBeEnabled();
  const apiAgain = (await snapshot()).data.workflows.find(
    (item) => item.title === cliWorkflowName,
  );
  assert.equal(apiAgain.selection.cliReasoning, undefined);
  const apiCount = requests.length;
  await page.getByRole("button", { name: "Run workflow", exact: true }).click();
  await expect
    .poll(() => requests.length, { timeout: 30000 })
    .toBe(apiCount + 1);
  assert.equal(requests.at(-1).model, "workflow-fixture");
  await expect
    .poll(
      async () =>
        (await snapshot()).data.flows.some(
          (flow) =>
            flow.taskId === apiAgain.id &&
            flow.selection.profileId === apiAgain.selection.profileId &&
            flow.status === "completed",
        ),
      { timeout: 30000 },
    )
    .toBe(true);
  await page
    .getByRole("button", { name: "Back to workflow", exact: true })
    .click();
  for (const [apiModel, apiEffort, storedEffort] of [
    ["workflow-fixture", "High", "high"],
    ["workflow-default", "Model default", "default"],
  ]) {
    await choose("Workflow model configuration", "Workflow fixture");
    await choose("Workflow model", apiModel);
    await page.locator('.react-flow__node[data-id="task-1"]').click();
    await choose("Node reasoning effort", apiEffort);
    await page
      .getByRole("button", { name: "Save workflow", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Run workflow", exact: true }),
    ).toBeEnabled();
    const apiDefinition = (await snapshot()).data.workflows.find(
      (item) => item.title === cliWorkflowName,
    );
    assert.equal(
      apiDefinition.graph.nodes.find((node) => node.id === "task-1")
        .reasoningEffort,
      storedEffort,
    );
    await choose("Workflow model configuration", "Workflow CLI fixture");
    await page.locator('.react-flow__node[data-id="task-1"]').click();
    await expect(
      page.getByRole("combobox", {
        name: "Node reasoning effort",
        exact: true,
      }),
    ).toContainText("Use workflow effort (Follow CLI default)");
    const inherited = await saveReopenRun(
      "workflow-cli-a",
      undefined,
      `api-${storedEffort}-to-cli`,
    );
    const inheritedNode = inherited.graph.nodes.find(
      (node) => node.id === "task-1",
    );
    assert(!Object.hasOwn(inheritedNode, "reasoningEffort"));
    assert(!Object.hasOwn(inheritedNode, "cliReasoning"));
    await choose("Workflow reasoning effort", "max");
    const updated = await saveReopenRun(
      "workflow-cli-a",
      "max",
      `api-${storedEffort}-inherit-max`,
    );
    assert(
      !Object.hasOwn(
        updated.graph.nodes.find((node) => node.id === "task-1"),
        "cliReasoning",
      ),
    );
  }
  assert.equal((await cliTurns()).length, 10);
  assert.equal(errors.length, 0, errors.join("\n"));
  assert.equal(await readFile(oldWorkflowPath, "utf8"), oldWorkflowData);
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      {
        requests: requests.length,
        cliRequests: await cliTurns(),
        workflows: (await snapshot()).data.workflows.length,
        runs: (await snapshot()).data.flows.length,
        executor: saved.graph.nodes.find((node) => node.kind === "agent")
          .executor,
        screenshots: artifacts,
        errors,
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS: workbench, selected agent, native CLI model switches and persisted default/max/custom/follow requests, repeated runs, menus, locale, themes and narrow desktop.",
  );
} catch (error) {
  await page
    ?.screenshot({ path: join(artifacts, "desktop-failure.png") })
    .catch(() => {});
  throw error;
} finally {
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await app?.close().catch(() => {});
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  const checked = relative(resolve(tmpdir()), resolve(data));
  if (!checked || checked.startsWith("..") || isAbsolute(checked))
    throw new Error("Unexpected workflow test directory");
  await rm(data, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  });
}
