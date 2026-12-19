import { hostStyles } from "../../../tools/test-host-styles.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { readFile, mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";

const root = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const pluginModule = require(join(root, "dist/index.cjs"));
const storagePath = await mkdtemp(join(tmpdir(), "yomni-workflow-ui-"));
const controller = new AbortController();
const listeners = new Set();
const background = new Set();
const dispatched = [];
let theme = "light",
  locale = "en",
  opened = "",
  available = true;
const executor = { source: "fixture.agents", id: "reviewer" };
const selection = {
  profileId: "fixture",
  model: "Fixture model",
  reasoningEffort: "medium",
};
const modelOptions = [
  {
    profileId: "fixture",
    name: "Local",
    models: [
      "Fixture model",
      "None model",
      "Default model",
      "Maximum model",
      "Compatible model",
    ],
    efforts: {
      "Fixture model": ["medium", "high"],
      "None model": ["none"],
      "Default model": ["default"],
      "Maximum model": ["max"],
      "Compatible model": ["medium", "high"],
    },
    defaultEfforts: {
      "Fixture model": "high",
      "None model": "none",
      "Default model": "default",
      "Maximum model": "max",
      "Compatible model": "medium",
    },
  },
  {
    profileId: "cli",
    name: "Native CLI",
    models: ["Native A", "Native B"],
    cliReasoningOptions: {
      "Native A": [
        "low",
        "high",
        "xhigh",
        "default",
        "max",
        "custom native id",
      ].map((id) => ({
        id,
        label: id === "high" ? id : `Native ${id}`,
        isDefault: id === "high",
      })),
      "Native B": [{ id: "high", label: "high" }],
    },
  },
];
const changed = () => {
  for (const response of listeners) response.write("data: changed\n\n");
};
const catalog = () => ({
  items: available
    ? [
        {
          id: "reviewer",
          name: "Code reviewer",
          kind: "agent",
          reference: executor,
        },
      ]
    : [],
  managers: [],
  unavailable: [],
});
const context = {
  projectId: "default",
  sessionId: "",
  workspacePath: root,
  runId: "ui",
  signal: controller.signal,
};
const scheduling = {
  options: async () => ({
    conversations: [],
    models: modelOptions,
  }),
  target: async (projectId, sessionId, chosen) => ({
    projectId,
    sessionId,
    // IPC schema parsing changes object key order without changing the selection.
    selection: {
      ...(chosen.cliReasoning !== undefined
        ? { cliReasoning: chosen.cliReasoning }
        : {}),
      profileId: chosen.profileId,
      model: chosen.model,
      reasoningEffort: chosen.reasoningEffort,
    },
  }),
  prepare: async (target) => ({
    ...target,
    sessionId: target.sessionId || randomUUID(),
  }),
  start: async (target, prompt, signal, options) => {
    signal.throwIfAborted();
    const profile = modelOptions.find(
      (item) => item.profileId === target.selection.profileId,
    );
    if (profile.cliReasoningOptions !== undefined) {
      assert(
        target.selection.cliReasoning === undefined ||
          profile.cliReasoningOptions[target.selection.model].some(
            (option) => option.id === target.selection.cliReasoning,
          ),
      );
    } else
      assert(
        profile.efforts[target.selection.model].includes(
          target.selection.reasoningEffort,
        ),
        "The runner must pass a supported effort for the final node model",
      );
    if (options?.executor && !available)
      throw new Error("Selected executor unavailable");
    dispatched.push({
      prompt,
      executor: options?.executor,
      selection: target.selection,
    });
    return { runId: randomUUID() };
  },
  snapshot: async () => ({
    outcome: "completed",
    text: "<handoff>Reviewed the project.</handoff>",
  }),
  stop: async () => {},
};
const plugin = await pluginModule.activate({
  pluginId: "yomni.workflow",
  storagePath,
  signal: controller.signal,
  grantedPermissions: new Set([
    "yomni.runs.schedule",
    "yomni.runs.delegate",
    "yomni.storage.read",
    "yomni.storage.write",
    "yomni.history.read",
    "yomni.runs.observe",
    "yomni.process.spawn",
  ]),
  withCallPolicy: (_policy, run) => run(),
  lifetime: {
    signal: controller.signal,
    defer: (close) =>
      controller.signal.addEventListener("abort", () => close(), {
        once: true,
      }),
    finalize: (close) =>
      controller.signal.addEventListener("abort", () => close(), {
        once: true,
      }),
  },
  invalidateUi: changed,
  resources: { signal: () => controller.signal },
  services: {
    executors: { call: async () => catalog() },
    runScheduling: {
      call(method, { args }, { signal }) {
        if (method === "startScheduledRun")
          return scheduling.start(args[0], args[1], signal, args[2]);
        const key = {
          schedulingOptions: "options",
          scheduledTarget: "target",
          prepareScheduled: "prepare",
          scheduledRunSnapshot: "snapshot",
          stopScheduledRun: "stop",
        }[method];
        if (!key) throw new Error("Unexpected scheduling call " + method);
        return scheduling[key](...args);
      },
      async *subscribe() {},
    },
  },
  tasks: {
    start({ run }) {
      const job = Promise.resolve().then(() =>
        run({ signal: controller.signal }),
      );
      background.add(job);
      job.finally(() => background.delete(job));
      return { id: randomUUID() };
    },
  },
});
const ui = plugin.renderers.find(
  (entry) => entry.id === "yomni.workflow.workbench",
);
assert(ui);
assert(!plugin.renderers.some((entry) => entry.id === "yomni.workflow.panel"));
const request = { id: ui.id, projectId: "default", sessionId: "", locale };
const snapshot = async () => ({
  locale,
  slot: "yomni.ui.workbench",
  theme: { mode: theme, accent: "#ef6624", colors: {} },
  view: await ui.render(request, context),
});
const driver = await build({
  plugins: [hostStyles],
  entryPoints: [join(root, "tests/browser-host.tsx")],
  bundle: true,
  write: false,
  platform: "browser",
  format: "esm",
  external: ["/workbench.js"],
  define: { "process.env.NODE_ENV": '"production"' },
  logLevel: "silent",
});
const server = createServer(async (req, res) => {
  try {
    if (req.url === "/changes") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": ready\n\n");
      listeners.add(res);
      req.on("close", () => listeners.delete(res));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    if (req.url === "/workbench.js" || req.url === "/driver.js") {
      res.setHeader("content-type", "text/javascript");
      res.end(
        req.url === "/workbench.js"
          ? await readFile(join(root, "dist/ui/workbench.js"))
          : driver.outputFiles[0].contents,
      );
      return;
    }
    if (req.url === "/action") await ui.act(JSON.parse(body), context, request);
    if (req.url === "/theme") {
      theme = body;
      changed();
    }
    if (req.url === "/locale") {
      locale = body;
      request.locale = locale;
      changed();
    }
    if (req.url === "/availability") {
      available = body === "true";
      changed();
    }
    if (req.url === "/open") {
      opened = body;
      res.end("ok");
      return;
    }
    if (
      ["/snapshot", "/action", "/theme", "/locale", "/availability"].includes(
        req.url,
      )
    ) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(await snapshot()));
      return;
    }
    res.setHeader("content-type", "text/html;charset=utf-8");
    res.end(
      '<style>html,body,#root{margin:0;height:100%;width:100%;overflow:hidden}</style><div id="root"></div><script type="module" src="/driver.js"></script>',
    );
  } catch (error) {
    res.statusCode = 500;
    res.end(String(error));
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${server.address().port}`;
const artifacts = join(root, "artifacts");
await mkdir(artifacts, { recursive: true });
let browser, page;
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  });
  page = await browser.newPage({
    viewport: { width: 1180, height: 820 },
    timezoneId: "Asia/Shanghai",
    reducedMotion: "reduce",
  });
  const errors = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.error(error);
  });
  const capture = async (name) => {
    await expect
      .poll(() =>
        page.evaluate(() =>
          [
            ...document.querySelectorAll(
              ".yomni-popover-morph,.yomni-dialog,.yomni-choice-content",
            ),
          ]
            .filter((element) => element.getBoundingClientRect().width)
            .every(
              (element) => Number(getComputedStyle(element).opacity) > 0.99,
            ),
        ),
      )
      .toBe(true);
    await expect
      .poll(() =>
        page.evaluate(() =>
          [...document.querySelectorAll(".yomni-wf-viewport")].every(
            (viewport) => {
              const bounds = viewport.getBoundingClientRect();
              return [...viewport.querySelectorAll(".react-flow__node")].every(
                (node) => {
                  const rect = node.getBoundingClientRect();
                  return rect.left >= bounds.left && rect.right <= bounds.right;
                },
              );
            },
          ),
        ),
      )
      .toBe(true);
    await page.screenshot({
      path: join(artifacts, `${name}.png`),
      fullPage: true,
      animations: "disabled",
    });
  };
  await page.goto(base);
  await expect(
    page.getByRole("heading", { name: "Workflows", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "New workflow", exact: true }).click();
  await expect(page.getByLabel("Workflow name", { exact: true })).toBeFocused();
  await expect(
    page.getByRole("button", { name: "Create", exact: true }),
  ).toBeDisabled();
  await capture("workflow-name-dialog-light");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "New workflow", exact: true }).click();
  await page
    .getByLabel("Workflow name", { exact: true })
    .fill("Project review draft");
  await expect(page.locator(".react-flow__node")).toHaveCount(0);
  await page.getByLabel("Workflow name", { exact: true }).press("Enter");
  await expect(
    page.getByRole("heading", { name: "Project review draft", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Rename workflow", exact: true })
    .click();
  await page
    .getByLabel("Workflow name", { exact: true })
    .fill("Project review");
  await page.getByLabel("Workflow name", { exact: true }).press("Enter");
  await expect(
    page.getByRole("heading", { name: "Project review", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "Workflow context", exact: true }),
  ).toHaveCount(0);
  const canvasBounds = await page.locator(".yomni-wf-viewport").boundingBox();
  assert(
    canvasBounds.height >= 760 && canvasBounds.width >= 1170,
    "The editor fills the available workbench",
  );
  await capture("workflow-canvas-full-light");
  await expect(
    page.locator('.react-flow__node[data-id="manual-trigger"]'),
  ).toBeVisible();
  await page.locator('.react-flow__node[data-id="manual-trigger"]').click();
  await expect(
    page.getByRole("combobox", { name: "Workflow model", exact: true }),
  ).toBeVisible();
  await capture("workflow-trigger-defaults-light");
  await expect(
    page.getByRole("button", { name: "Delete node", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Close details", exact: true })
    .click();
  await page.locator('.react-flow__node[data-id="task-1"]').click();
  await page
    .getByRole("textbox", { name: "Prompt", exact: true })
    .fill("Review the project and report defects.");
  for (const [model, label] of [
    ["None model", "None"],
    ["Default model", "Model default"],
    ["Maximum model", "Maximum"],
  ]) {
    await page
      .getByRole("combobox", { name: "Node model", exact: true })
      .click();
    await page.getByRole("option", { name: model, exact: true }).click();
    await page
      .getByRole("combobox", { name: "Node reasoning effort", exact: true })
      .click();
    await expect(
      page.getByRole("option", { name: label, exact: true }),
    ).toBeVisible();
    await page.getByRole("option", { name: label, exact: true }).click();
  }
  await page.getByRole("combobox", { name: "Node model", exact: true }).click();
  await page
    .getByRole("option", { name: "Fixture model", exact: true })
    .click();
  await page
    .getByRole("combobox", { name: "Node reasoning effort", exact: true })
    .click();
  await page.getByRole("option", { name: "High", exact: true }).click();
  await page.getByRole("combobox", { name: "Node model", exact: true }).click();
  await page
    .getByRole("option", { name: "Compatible model", exact: true })
    .click();
  await expect(
    page.getByRole("combobox", { name: "Node reasoning effort", exact: true }),
  ).toHaveText("High");
  await page
    .getByRole("combobox", { name: "Node reasoning effort", exact: true })
    .click();
  await page
    .getByRole("option", { name: "Use workflow effort (High)", exact: true })
    .click();
  await page.getByRole("combobox", { name: "Node model", exact: true }).click();
  await page
    .getByRole("option", { name: "Default model", exact: true })
    .click();
  await expect(
    page.getByRole("combobox", { name: "Node reasoning effort", exact: true }),
  ).toHaveText("Use workflow effort (Model default)");
  await page.getByRole("combobox", { name: "Agent", exact: true }).click();
  await expect(
    page.getByRole("option", { name: "Code reviewer", exact: true }),
  ).toBeVisible();
  await capture("workflow-agent-picker-light");
  await page
    .getByRole("option", { name: "Code reviewer", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Save workflow", exact: true })
    .click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Run workflow", exact: true }),
  ).toBeVisible();
  let state = await snapshot();
  assert.equal(state.view.data.workflows.length, 1);
  assert.deepEqual(
    state.view.data.workflows[0].graph.nodes.find(
      (node) => node.kind === "agent",
    ).executor,
    executor,
  );
  assert.equal(dispatched.length, 0, "Saving must not execute the workflow");
  await page.locator('.react-flow__node[data-id="task-1"]').click();
  await capture("workflow-editor-light");
  await page.request.post(`${base}/theme`, { data: "dark" });
  await expect(page.locator(".yomni-wf-workbench")).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await page.getByRole("combobox", { name: "Agent", exact: true }).click();
  await capture("workflow-agent-picker-dark");
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Close details", exact: true })
    .click();
  await page.getByRole("button", { name: "Run workflow", exact: true }).click();
  await expect(page.locator(".yomni-wf-run-detail")).toBeVisible();
  await expect
    .poll(async () => (await snapshot()).view.data.flows[0]?.status)
    .toBe("completed");
  await expect(
    page.locator(".yomni-management-header-actions .yomni-wf-run-status"),
  ).toHaveText("Completed");
  assert.deepEqual(
    dispatched[0].executor,
    executor,
    "The selected public executor reference must reach scheduling.start",
  );
  assert.equal(dispatched[0].selection.model, "Default model");
  assert.equal(dispatched[0].selection.reasoningEffort, "default");
  await page.locator('.react-flow__node[data-id="task-1"]').click();
  await page
    .getByRole("button", { name: "Open conversation", exact: true })
    .click();
  assert(opened);
  await capture("workflow-run-dark");
  await page
    .getByRole("button", { name: "Back to workflow", exact: true })
    .click();
  await page.getByRole("button", { name: "Run history", exact: true }).click();
  const history = page.getByRole("dialog", {
    name: "Run history",
    exact: true,
  });
  await expect(history.locator(".yomni-wf-run-row")).toHaveCount(1);
  await capture("workflow-history-dialog-dark");
  await history.locator(".yomni-wf-run-row").click();
  await expect(page.locator(".yomni-wf-run-detail")).toBeVisible();
  await page
    .getByRole("button", { name: "Back to workflow", exact: true })
    .click();
  await page.request.post(`${base}/availability`, { data: "false" });
  await page.locator('.react-flow__node[data-id="task-1"]').click();
  await expect(
    page.getByRole("combobox", { name: "Agent", exact: true }),
  ).toHaveAttribute("placeholder", "Selected agent unavailable");
  await capture("workflow-agent-unavailable");
  await page
    .getByRole("button", { name: "Close details", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Back to workflows", exact: true })
    .click();
  await capture("workflow-list-dark");
  await page.request.post(`${base}/locale`, { data: "zh-CN" });
  await expect(
    page.getByRole("heading", { name: "工作流", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Project review", exact: true })
    .click();
  await page.setViewportSize({ width: 540, height: 820 });
  await page.locator('.react-flow__node[data-id="task-1"]').click();
  await capture("workflow-editor-narrow-dark-zh");
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "返回工作流列表", exact: true })
    .click();
  await page.request.post(`${base}/theme`, { data: "light" });
  await capture("workflow-list-narrow-light-zh");
  await page.setViewportSize({ width: 1180, height: 820 });
  await page.request.post(`${base}/locale`, { data: "en" });
  await page
    .getByRole("button", { name: "Project review actions", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Delete workflow", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await capture("workflow-delete-dialog");
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(
    page.getByText("No workflows yet", { exact: true }),
  ).toBeVisible();
  state = await snapshot();
  assert.equal(
    state.view.data.flows.length,
    1,
    "Removing a definition must preserve run history",
  );
  // Native reasoning values must survive both workflow and node editors without API enum coercion.
  await page.getByRole("button", { name: "New workflow", exact: true }).click();
  await page
    .getByLabel("Workflow name", { exact: true })
    .fill("Native reasoning");
  await expect(page.locator(".react-flow__node")).toHaveCount(0);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.locator('.react-flow__node[data-id="task-1"]').click();
  await page
    .getByRole("textbox", { name: "Prompt", exact: true })
    .fill("Exercise native reasoning");
  const choose = async (label, option) => {
    if (
      !(await page.getByRole("combobox", { name: label, exact: true }).count())
    )
      await page
        .locator(
          `.react-flow__node[data-id="${label.startsWith("Workflow") ? "manual-trigger" : "task-1"}"]`,
        )
        .click();
    await page.getByRole("combobox", { name: label, exact: true }).click();
    await page.getByRole("option", { name: option, exact: true }).click();
  };
  const inspect = async () => {
    if (
      !(await page
        .getByRole("combobox", { name: "Node reasoning effort", exact: true })
        .count())
    )
      await page.locator('.react-flow__node[data-id="task-1"]').click();
  };
  const save = async () => {
    await page
      .getByRole("button", { name: "Save workflow", exact: true })
      .click();
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Run workflow", exact: true }),
    ).toBeEnabled();
  };
  const runNative = async (expected) => {
    const before = dispatched.length;
    await page
      .getByRole("button", { name: "Run workflow", exact: true })
      .click();
    await expect.poll(() => dispatched.length).toBe(before + 1);
    await expect(
      page.locator(".yomni-management-header-actions .yomni-wf-run-status"),
    ).toHaveText("Completed");
    assert.equal(dispatched.at(-1).selection.cliReasoning, expected);
    await page
      .getByRole("button", { name: "Back to workflow", exact: true })
      .click();
  };
  await choose("Workflow model configuration", "Native CLI");
  await expect(
    page.getByRole("combobox", {
      name: "Workflow reasoning effort",
      exact: true,
    }),
  ).toHaveText("High");
  await choose("Workflow reasoning effort", "Native default");
  await save();
  await inspect();
  await expect(
    page.getByRole("combobox", { name: "Node reasoning effort", exact: true }),
  ).toHaveText("Use workflow effort (Native default)");
  await runNative("default");
  for (const [label, id] of [
    ["Native max", "max"],
    ["Native custom native id", "custom native id"],
  ]) {
    await inspect();
    await choose("Node reasoning effort", label);
    await save();
    const persisted = (await snapshot()).view.data.workflows[0];
    assert.equal(persisted.selection.cliReasoning, "default");
    assert.equal(
      persisted.graph.nodes.find((node) => node.kind === "agent").cliReasoning,
      id,
    );
    await page
      .getByRole("button", { name: "Back to workflows", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Native reasoning", exact: true })
      .click();
    await inspect();
    await expect(
      page.getByRole("combobox", {
        name: "Node reasoning effort",
        exact: true,
      }),
    ).toHaveText(label);
    await runNative(id || undefined);
  }
  await inspect();
  await page.request.post(`${base}/theme`, { data: "dark" });
  await page.request.post(`${base}/locale`, { data: "zh-CN" });
  await page
    .getByRole("combobox", { name: "节点思考等级", exact: true })
    .click();
  await expect(
    page.getByRole("option", { name: "高", exact: true }),
  ).toBeVisible();
  await capture("workflow-cli-native-picker-dark-zh");
  await page.keyboard.press("Escape");
  await page.request.post(`${base}/locale`, { data: "en" });
  await page.request.post(`${base}/theme`, { data: "light" });
  await choose("Workflow model", "Native B");
  await expect(
    page.getByRole("combobox", {
      name: "Workflow reasoning effort",
      exact: true,
    }),
  ).toHaveText("High");
  await save();
  assert.equal(
    (await snapshot()).view.data.workflows[0].selection.cliReasoning,
    "high",
  );
  await choose("Workflow model configuration", "Local");
  await save();
  const apiWorkflow = (await snapshot()).view.data.workflows[0];
  assert(!("cliReasoning" in apiWorkflow.selection));
  assert(
    !(
      "cliReasoning" in
      apiWorkflow.graph.nodes.find((node) => node.kind === "agent")
    ),
  );
  await inspect();
  await choose("Node reasoning effort", "High");
  await choose("Node model configuration", "Native CLI");
  await expect(
    page.getByRole("combobox", { name: "Node reasoning effort", exact: true }),
  ).toHaveText("Use workflow effort (High)");
  await choose("Node model configuration", "Use workflow configuration");
  await choose("Node model", "Use workflow model");
  for (const [apiModel, apiEffort] of [
    ["Fixture model", "High"],
    ["Default model", "Model default"],
  ]) {
    await choose("Workflow model configuration", "Local");
    await choose("Workflow model", apiModel);
    await inspect();
    await choose("Node reasoning effort", apiEffort);
    await save();
    await choose("Workflow model configuration", "Native CLI");
    await inspect();
    await expect(
      page.getByRole("combobox", {
        name: "Node reasoning effort",
        exact: true,
      }),
    ).toHaveText("Use workflow effort (High)");
    await save();
    const node = (await snapshot()).view.data.workflows[0].graph.nodes.find(
      (item) => item.kind === "agent",
    );
    assert(!Object.hasOwn(node, "reasoningEffort"));
    assert(!Object.hasOwn(node, "cliReasoning"));
    await page
      .getByRole("button", { name: "Back to workflows", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Native reasoning", exact: true })
      .click();
    await inspect();
    await expect(
      page.getByRole("combobox", {
        name: "Node reasoning effort",
        exact: true,
      }),
    ).toHaveText("Use workflow effort (High)");
    await runNative("high");
    await choose("Workflow reasoning effort", "Native max");
    await save();
    await runNative("max");
  }
  assert.deepEqual(errors, []);
  console.log(
    `workflow workbench browser acceptance passed; screenshots: ${artifacts}`,
  );
} catch (error) {
  console.error(
    await page?.evaluate(() =>
      [
        ...document.querySelectorAll(
          ".yomni-wf,.yomni-wf-viewport,.react-flow__node",
        ),
      ].map((element) => ({
        className: element.className,
        width: element.getBoundingClientRect().width,
        height: element.getBoundingClientRect().height,
        visibility: getComputedStyle(element).visibility,
        transform: getComputedStyle(element).transform,
      })),
    ),
  );
  await page
    ?.screenshot({
      path: join(artifacts, "workflow-failure.png"),
      animations: "disabled",
    })
    .catch(() => {});
  throw error;
} finally {
  await browser?.close();
  controller.abort();
  await Promise.allSettled([...background]);
  for (const response of listeners) response.end();
  await new Promise((done) => server.close(done));
  await pluginModule.deactivate?.();
  await rm(storagePath, { recursive: true, force: true });
}
