import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import {
  nativeContributionCall,
  nativeServiceCall,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";

const host = process.cwd();
const artifacts = join(
  host,
  "artifacts/desktop",
  `unified-transcript-${Date.now()}`,
);
const profile = join(artifacts, "profile");
const workspace = join(artifacts, "workspace");
await mkdir(profile, { recursive: true });
await mkdir(workspace);
const configPath = join(artifacts, "config.yml");
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
await writeFile(configPath, stringify(config));
const plugins = await prepareBundledPlugins();
const fixture = await readFile(
  join(host, "../../plugins/model-cli/tests/fixtures/mock-codex.cjs"),
  "utf8",
);
await writeFile(
  join(artifacts, "codex.cjs"),
  'if (process.argv.includes("--version")) { console.log("codex-cli 1.0.0"); process.exit(0); }\n' +
    fixture
      .replace("function complete() {", "async function complete() {")
      .replace('  notify("item/agentMessage/delta", { delta: "native answer" });', [
        '  notify("item/started", { item: { id: "web", type: "webSearch", action: { type: "search" } } });',
        '  notify("item/completed", { item: { id: "web", type: "webSearch", query: "Codex recorded search" } });',
        '  notify("item/agentMessage/delta", { delta: "native answer" });',
      ].join("\n"))
      .replace(
        '  notify("item/completed", {',
        '  await new Promise(resolve => setTimeout(resolve, 6500));\n  notify("item/completed", {',
      ),
);
await writeFile(
  join(artifacts, "codex.cmd"),
  '@node "%~dp0\\codex.cjs" %*\r\n',
);
const pathKey = Object.keys(process.env).find((key) => /^path$/i.test(key));
console.log(artifacts);
const app = await electron.launch({
  args: ["--disable-gpu", join(host, "tests/desktop/bootstrap.mjs")],
  cwd: host,
  env: {
    ...process.env,
    [pathKey]: [artifacts, process.env[pathKey]].join(delimiter),
    YOMNI_TEST_DATA: profile,
    YOMNI_DATA_DIR: profile,
    YOMNI_DEFAULT_CONFIG: configPath,
    YOMNI_PLUGINS_DIR: plugins,
    YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
    ELECTRON_RENDERER_URL: "",
  },
  timeout: 45000,
});
const server = createServer(respond);
let page;
try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  page = await workbenchPage(app);
  page.setDefaultTimeout(12000);
  const rendererErrors = [];
  page.on("pageerror", (error) => rendererErrors.push(error.message));
  const capture = async (file) => {
    // The disclosure height is animated by Motion outside CSS transitions.
    await page.waitForTimeout(550);
    await page.screenshot({
      path: join(artifacts, file),
      animations: "disabled",
    });
  };
  const call = (alias, method, input = {}) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  const write = (method, ...args) => call("workflowWrite", method, { args });
  await expect(
    page.locator(".composer :is(textarea,.composer-rich-input):visible").last(),
  ).toBeVisible({ timeout: 30000 });
  const globalTrigger = page.locator(".approval-mode-trigger:visible").last();
  await globalTrigger.click();
  const globalChoices = page.locator(".approval-mode-popover:visible").getByRole("menuitemradio");
  await expect(globalChoices).toHaveCount(3);
  await globalChoices.last().click();
  const confirmation = page.locator(".full-access-confirmation:visible");
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole("button", { name: /^(Cancel|取消)$/ }).click();
  await expect(confirmation).toBeHidden();
  await expect(globalTrigger).not.toHaveAttribute("data-mode", "full");
  const model = "review-fixture";
  const connection = await call("modelOperations", "save", {
    name: "Transcript QA",
    protocol: "openai-chat",
    baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
    apiKey: "isolated-fixture",
    models: [model],
    defaultModel: model,
    enabled: true,
  });
  await call("projectOperations", "importDirectory", {
    path: workspace,
    displayName: "Transcript QA",
  });
  const project = (await call("projects", "list")).items.find(
    ({ path }) => path === workspace,
  );
  assert.ok(project);
  const specs = [
    { name: "Codex", harness: "yomni.model-cli.codex-runtime" },
    { name: "Pi", harness: "yomni.pi-agent.runtime" },
    { name: "Yomni", harness: "yomni.default-agent.runtime" },
  ];
  for (const spec of specs) {
    const conversation = await write("create", project.id);
    spec.id = conversation.id;
    const toolCallId = randomUUID();
    const failedCallId = randomUUID();
    const messages = [
      {
        role: "user",
        content: "Check the workspace and summarize what is ready.",
      },
      {
        role: "assistant",
        thinking: "Inspect the working tree first.",
        reasoning: { tokens: 24, durationMs: 800, estimated: false },
        content: "I’ll check the project status and verify the build output.",
        phase: "commentary",
      },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: toolCallId,
            name: "cli.commandExecution",
            input: { command: "git status --short", cwd: workspace },
          },
          {
            id: failedCallId,
            name: "cli.commandExecution",
            input: { command: "npm run verify", cwd: workspace },
          },
        ],
      },
      {
        role: "tool",
        toolCallId,
        content: "M  src/status.ts\nInspection marker: status output",
        outcome: "completed",
        commandOutcome: { exitCode: 0 },
      },
      {
        role: "tool",
        toolCallId: failedCallId,
        content: "A previous check returned an error.",
        outcome: "failed",
        commandOutcome: { exitCode: 1 },
      },
      {
        role: "assistant",
        content:
          "**Workspace status**\n\nThe status file is ready for review. The verification command returned an error that needs attention.",
        phase: "final_answer",
        metrics: {
          model,
          durationMs: 8200,
          thinkingDurationMs: 800,
          thinkingTokens: 24,
          thinkingTokensEstimated: false,
          usage: { inputTokens: 88, outputTokens: 58 },
          usageSource: "provider",
        },
      },
    ];
    for (const message of messages)
      await write(
        "appendMessage",
        spec.id,
        { id: randomUUID(), createdAt: new Date().toISOString(), ...message },
        project.id,
      );
    await write("update", spec.id, { title: `${spec.name} transcript` });
    await page.evaluate(
      ({ key, selection }) =>
        localStorage.setItem(key, JSON.stringify(selection)),
      {
        key: `yomni.conversation.model.v1:${encodeURIComponent(project.id)}:${encodeURIComponent(spec.id)}`,
        selection: {
          profileId: connection.id,
          model,
          reasoningEffort: "none",
          harness: spec.harness,
        },
      },
    );
  }
  const appearance = (mode) =>
    nativeServiceCall(page, "appearance", "setMode", { mode });
  await appearance("dark");
  await resizeNativeWorkbench(app, page, 1280, 835);
  async function inspect(spec, openScreenshot, collapsedScreenshot) {
    if (spec === specs[0]) {
      const trigger = page.locator(".approval-project-trigger:visible").first();
      await expect(trigger).toBeVisible({ timeout: 15000 });
      const popup = page.locator(".approval-mode-popover:visible");
      await expect(page.locator(".project-access-dialog:visible")).toHaveCount(0);
      await expect(popup).toHaveCount(0);
      await expect(trigger).toHaveCSS("font-size", "12px");
      await trigger.press("Enter");
      const items = popup.getByRole("menuitemradio");
      await expect(items).toHaveCount(3);
      assert.ok((await popup.boundingBox()).width <= 310);
      await capture("project-menu-dark.png");
      await items.first().press("ArrowDown");
      await expect(items.nth(1)).toBeFocused();
      await items.nth(1).press("Escape");
      await expect(trigger).toBeFocused();
      await expect(popup).toHaveCount(0);
      await appearance("light");
      await trigger.click();
      await items.first().click();
      await expect(trigger).toHaveAttribute("data-mode", "review");
      await expect(popup).toHaveCount(0);
    }
    await page
      .locator(`.app-sidebar [data-sidebar-session="${spec.id}"]:visible`)
      .last()
      .click();
    if (spec.name === "Pi") await resizeNativeWorkbench(app, page, 760, 720);
    const pane = page.locator(
      `.conversation-pane[data-conversation-id="${spec.id}"][data-conversation-visible=true]`,
    );
    const transcript = pane.locator(".conversation-turn:visible").last();
    await expect(
      transcript.getByText("Workspace status", { exact: true }),
    ).toBeVisible();
    const activity = transcript.locator(".yomni-agent-activity-toggle");
    await expect(activity).toHaveAttribute("aria-expanded", "false");
    if (collapsedScreenshot) await capture(collapsedScreenshot);
    await activity.press("Enter");
    await expect(activity).toHaveAttribute("aria-expanded", "true");
    const thought = transcript
      .locator(".yomni-agent-reasoning > button")
      .first();
    await expect(thought).not.toContainText(/tokens|秒|second/i);
    if ((await thought.getAttribute("aria-expanded")) !== "true")
      await thought.click();
    await expect(
      transcript.getByText("Inspect the working tree first."),
    ).toBeVisible();
    await thought.click();
    const group = transcript.locator(".yomni-agent-tool-group-toggle");
    await expect(group).toHaveAttribute("aria-expanded", "false");
    await group.press("Enter");
    await expect(transcript.locator(".yomni-agent-tool-list")).toBeVisible();
    const command = transcript.getByRole("button", {
      name: /git status --short/,
    });
    await expect(command).toBeVisible();
    if (openScreenshot) {
      await command.hover();
      await capture("hover-" + openScreenshot);
    }
    await command.press("Enter");
    await expect(command).toHaveAttribute("aria-expanded", "true");
    await expect(
      transcript.getByText("Inspection marker: status output", {
        exact: false,
      }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(command).toHaveAttribute("aria-expanded", "true");
    await expect(
      transcript.getByText("Workspace status", { exact: true }),
    ).toBeVisible();
    if (openScreenshot) {
      await expect(
        transcript.getByText("Inspection marker: status output", {
          exact: false,
        }),
      ).toBeInViewport();
      await capture(openScreenshot);
    }
    assert.ok(
      await transcript.evaluate(
        (node) => node.scrollWidth <= node.clientWidth + 1,
      ),
    );
    await command.click();
    await expect(command).toHaveAttribute("aria-expanded", "false");
    const filter = transcript.locator(".process-trace-filter");
    await filter.click();
    await expect(transcript.locator(".cli-command-toggle")).toHaveCount(1);
    await expect(transcript.locator(".cli-command-toggle")).toContainText(
      "npm run verify",
    );
    const failed = transcript.locator(".cli-command-toggle");
    await failed.click();
    await expect(transcript.locator(".cli-command-exit")).toContainText(
      /(?:Exit code|退出码) 1/,
    );
    await filter.click();
    await expect(command).toBeVisible();
    await activity.click();
    await expect(activity).toHaveAttribute("aria-expanded", "false");
    if (spec.name === "Pi") {
      await page
        .getByRole("button", { name: /Find in conversation|在对话中查找/ })
        .click();
      const find = page.locator(".conversation-find-bar input:visible");
      await find.fill("Inspection marker: status output");
      await expect(activity).toHaveAttribute("aria-expanded", "true");
      await expect(command).toHaveAttribute("aria-expanded", "true");
      await find.press("Escape");
      await expect(find).not.toBeVisible();
    }
  }
  await inspect(
    specs[0],
    "codex-expanded-light.png",
    "codex-collapsed-light.png",
  );
  await appearance("dark");
  await inspect(specs[1], "pi-expanded-dark-narrow.png");
  await appearance("light");
  await resizeNativeWorkbench(app, page, 1150, 820);
  await expect(page.locator(".app-sidebar:visible")).toBeVisible();
  await inspect(specs[2], "yomni-expanded-light.png");
  console.log("Codex, Pi and Yomni transcript fixtures passed");
  const native = await call("connectionOperations", "save", {
    name: "Isolated Codex protocol fixture",
    adapterId: "codex",
    executable: join(artifacts, "codex.cjs"),
    authentication: "isolated-cli",
    models: ["fixture-long-model-name"],
    enabled: true,
  });
  await page.evaluate(
    ({ key, profileId }) => {
      localStorage.setItem(
        key,
        JSON.stringify({
          profileId,
          model: "fixture-long-model-name",
          reasoningEffort: "none",
        }),
      );
      localStorage.setItem("yomni.locale", "zh-CN");
    },
    {
      key: `yomni.conversation.model.v1:${encodeURIComponent(project.id)}:${encodeURIComponent(specs[0].id)}`,
      profileId: native.id,
    },
  );
  await page.reload();
  await page
    .locator(`.app-sidebar [data-sidebar-session="${specs[0].id}"]:visible`)
    .last()
    .click();
  const codexPane = page.locator(
    `.conversation-pane[data-conversation-id="${specs[0].id}"][data-conversation-visible=true]`,
  );
  const composer = codexPane
    .locator(".composer :is(textarea,.composer-rich-input):visible")
    .last();
  await composer.fill("Show a live command in the compact transcript.");
  await composer.press("Enter");
  const live = codexPane
    .locator(".process-turn .yomni-agent-activity[data-status=running]")
    .last();
  await expect(
    live.getByRole("button", { name: /fixture command/ }).last(),
  ).toBeVisible({ timeout: 16000 });
  const liveActivity = live.locator(".yomni-agent-activity-toggle");
  const sweep = liveActivity.locator("[data-activity-running=true]").first();
  await expect(sweep).toBeVisible();
  await expect(sweep).toHaveCSS("animation-name", "yomni-activity-sweep");
  const position = await sweep.evaluate(el => getComputedStyle(el).backgroundPositionX);
  await expect.poll(() => sweep.evaluate(el => getComputedStyle(el).backgroundPositionX)).not.toEqual(position);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(sweep).toHaveCSS("animation-name", "none");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const liveSummary = live.locator(".yomni-agent-activity-summary");
  await expect(liveSummary).toBeHidden();
  await liveActivity.press("Enter");
  await expect(liveSummary).toBeVisible();
  await expect(liveSummary).toHaveText("fixture command");
  await liveActivity.press("Enter");
  await expect(liveSummary).toBeHidden();
  const toolbar = codexPane.locator(".composer .yomni-prompt-input-toolbar:visible").last();
  const checkToolbar = async () => {
    const layout = await toolbar.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      const options = node.querySelector(".yomni-prompt-input-options");
      const send = options.querySelector(".yomni-prompt-input-submit");
      const plus = node.querySelector(".composer-utility-menu");
      return {
        height: rect.height,
        width: rect.width,
        excess: node.scrollWidth - node.clientWidth,
        left: plus.getBoundingClientRect().left - rect.left,
        right: rect.right - send.getBoundingClientRect().right,
        rows: getComputedStyle(node).flexWrap,
      };
    });
    assert.ok(layout.height <= 36 && layout.excess <= 1 && Math.abs(layout.left) <= 1 &&
      Math.abs(layout.right) <= 1, JSON.stringify(layout));
  };
  await checkToolbar();
  await capture("codex-running-light.png");
  await composer.fill("Queued draft");
  await checkToolbar();
  // Exercise a split pane without resizing the OS window or changing the sidebar.
  const surface = codexPane.locator(".composer-with-accessory:visible").last();
  for (const width of [656, 560, 390, 462]) {
    await surface.evaluate((node, size) => { node.style.width = size + "px"; }, width);
    await checkToolbar();
  }
  await expect(toolbar.locator(".yomni-workspace-shortcuts")).toBeHidden();
  await expect(toolbar.locator(".approval-project-trigger > span")).toBeHidden();
  await expect(toolbar.locator(".approval-project-trigger")).toHaveCSS("width", "28px");
  await checkToolbar();
  await capture("composer-narrow-running.png");
  const stats = surface.locator(".composer-run-panel .statistics-items:visible");
  await expect(stats).toBeVisible();
  assert.ok(await stats.evaluate(node => node.offsetHeight <= 32), "running metrics fit one row");
  await toolbar.locator(".approval-project-trigger").click();
  await capture("composer-narrow-menu.png");
  await page.keyboard.press("Escape");
  await surface.evaluate(node => node.style.removeProperty("width"));
  await composer.fill("");
  await checkToolbar();
  const newest = codexPane.locator(".conversation-turn").last();
  await expect(newest.getByText("native answer", { exact: true })).toBeVisible({
    timeout: 16000,
  });
  await expect(newest.locator(".yomni-agent-activity-toggle")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(newest.locator("[data-activity-running=true]")).toHaveCount(0);
  const completedGroup = newest.locator(".yomni-agent-tool-group-toggle").last();
  if ((await completedGroup.getAttribute("aria-expanded")) !== "true") await completedGroup.click();
  await expect(newest.locator(".yomni-tool-execution-summary").filter({ hasText: "Codex recorded search" })).toBeVisible();
  await capture("codex-native-web.png");
  await composer.fill("Check the default completion behavior in a new turn.");
  await composer.press("Enter");
  await expect(
    newest.getByText("Check the default completion behavior in a new turn.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(newest.getByText("native answer", { exact: true })).toBeVisible({
    timeout: 16000,
  });
  await expect(newest.locator(".yomni-agent-activity-toggle")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  console.log(
    "Live Codex protocol fixture streamed a command, preserved deliberate expansion, and collapsed new activity on completion by default",
  );
  const session = specs[2].id;
  await page
    .locator(`.app-sidebar [data-sidebar-session="${session}"]:visible`)
    .last()
    .click();
  const yomni = page.locator(
    `.conversation-pane[data-conversation-id="${session}"][data-conversation-visible=true]`,
  );
  const input = yomni
    .locator(".composer :is(textarea,.composer-rich-input):visible")
    .last();
  await appearance("dark");
  await resizeNativeWorkbench(app, page, 1280, 835);
  await input.fill("Transcript plugin check");
  await input.press("Enter");
  const current = yomni.locator(".conversation-turn").last();
  const approval = page.locator(".yomni-agent-tool-approval:visible").first();
  await expect(approval).toBeVisible({ timeout: 16000 });
  await expect(current.locator(".yomni-agent-activity-toggle")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(current.locator(".yomni-agent-tool-list")).toBeVisible();
  await expect(current.locator(".yomni-agent-tool-group-toggle")).toHaveCount(
    0,
  );
  await approval.getByRole("button", { name: /^After$|^修改后$/ }).click();
  await expect(approval.locator(".yomni-diff-after")).toContainText(
    "Plugin rendering evidence",
  );
  await approval.getByRole("button", { name: /^Diff$|^差异$/ }).click();
  await expect(approval.locator(".yomni-review-file")).toContainText(
    "review.txt",
  );
  await expect(approval.locator(".yomni-review-counts")).toContainText("+1");
  await expect(current.locator(".yomni-agent-activity-toggle")).toContainText(/等待审批|Waiting for approval/);
  await expect(current.locator('.yomni-tool-execution[data-state="pending"] .yomni-tool-execution-metric:visible')).toHaveCount(0);
  await capture("yomni-approval.png");
  const remember = approval.getByRole("button", {
    name: /Always allow|确认始终允许/i,
  });
  await remember.hover();
  await expect(
    page.getByText(/始终允许仅限此项目|Always allow covers ordinary/).last(),
  ).toBeVisible();
  await capture("approval-scope.png");
  await page.mouse.move(10, 10);
  await expect(
    approval.getByRole("button", { name: /Always allow|确认始终允许/i }),
  ).toBeVisible();
  await approval
    .getByRole("button", { name: /^(Allow once|允许一次)$/i })
    .click();
  await expect(current.locator(".yomni-agent-activity")).toHaveAttribute(
    "data-status",
    "complete",
    { timeout: 16000 },
  );
  await expect(
    current.getByText("Local file ready.", { exact: true }),
  ).toHaveCount(1);
  await expect(
    current.getByText("Local file ready.", { exact: true }),
  ).toBeVisible();
  assert.equal(
    (await readFile(join(workspace, "review.txt"), "utf8")).trim(),
    "Plugin rendering evidence",
  );
  for (const selector of [
    ".yomni-agent-activity-toggle",
    ".yomni-agent-tool-group-toggle",
    ".yomni-tool-execution-summary",
  ]) {
    const toggle = current.locator(selector).first();
    await expect(toggle).toBeVisible();
    if ((await toggle.getAttribute("aria-expanded")) !== "true")
      await toggle.click();
  }
  const diff = current.locator(".yomni-agent-diff-lines").first();
  await expect(diff).toContainText("Plugin rendering evidence");
  await diff.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await expect(diff).toBeInViewport();
  await expect(current.locator(".yomni-decision-receipt")).toHaveCount(0);
  await capture("yomni-plugin-diff.png");
  console.log("Yomni local tool, approval, file and plugin diff passed");
  await resizeNativeWorkbench(app, page, 1376, 888);
  await input.fill("Transcript question check");
  await input.press("Enter");
  const question = yomni.locator(
    ".yomni-question-interaction[data-status=waiting]",
  );
  await expect(question).toBeVisible({ timeout: 16000 });
  await expect(current.locator(".yomni-agent-tool-list")).toBeVisible();
  await expect(current.locator(".yomni-agent-tool-group-toggle")).toHaveCount(
    0,
  );
  await expect(question.locator(".yomni-question-prompt")).toBeHidden();
  await question
    .getByRole("radio")
    .filter({ hasText: "标题和命中片段" })
    .click();
  await expect(
    question
      .locator("footer")
      .getByRole("button", { name: /添加附件|Attach files/ }),
  ).toBeVisible();
  await capture("yomni-question.png");
  await resizeNativeWorkbench(app, page, 760, 720);
  await capture("question-narrow.png");
  await resizeNativeWorkbench(app, page, 1376, 888);
  await yomni
    .getByRole("button", { name: /Show in conversation|放在对话中/ })
    .click();
  await expect(current.locator(".yomni-decision")).toBeVisible();
  await capture("inline-question.png");
  await yomni
    .getByRole("button", { name: /Pin to composer|固定到输入框/ })
    .click();
  await expect(
    yomni.locator("[data-decision-dock] .yomni-decision"),
  ).toBeVisible();
  await yomni.getByRole("button", { name: /Review later|稍后处理/ }).click();
  await yomni.locator(".yomni-decision-resume").click();
  await expect(question.getByRole("radio").first()).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await question.getByRole("button", { name: /Next|下一题/ }).click();
  await question.getByRole("radio").filter({ hasText: "Keep changes" }).click();
  await question
    .getByRole("button", { name: /Submit answers|提交回答/ })
    .click();
  await expect(
    current.getByText("Answer recorded.", { exact: true }),
  ).toHaveCount(1, { timeout: 16000 });
  console.log(
    "Interactive plugin was exposed and its answer returned to the model",
  );
  await expect(current.locator(".yomni-agent-activity")).toHaveAttribute("data-status", "complete");
  const answerTurn = current.locator(".yomni-agent-activity-toggle").first();
  await expect(answerTurn).toHaveAttribute("aria-expanded", "false");
  await answerTurn.click();
  const group = current.locator(".yomni-agent-tool-group-toggle").first();
  if (await group.isVisible() && await group.getAttribute("aria-expanded") !== "true") await group.click();
  const answeredSummary = current.locator(".yomni-tool-execution-summary").filter({hasText: /已回答 2 个问题|Answered 2 questions/});
  await expect(answeredSummary).toBeVisible();
  if (await answeredSummary.getAttribute("aria-expanded") !== "true") await answeredSummary.click();
  const answers = current.locator(".yomni-question-answers");
  await expect(answers.locator("dd")).toHaveText(["标题和命中片段", "Keep changes"]);
  await expect(current.locator(".yomni-tool-execution-raw, .yomni-decision-receipt")).toHaveCount(0);
  await answers.scrollIntoViewIfNeeded();
  await capture("answers-dark.png");
  await appearance("light");
  await resizeNativeWorkbench(app, page, 760, 720);
  await answers.scrollIntoViewIfNeeded();
  await capture("answers-light.png");
  await resizeNativeWorkbench(app, page, 1376, 888);
  await appearance("dark");
  // First action used Allow once. The second must ask, the third should reuse the saved rule.
  for (const file of ["remembered", "repeated", "revoked"]) {
    await input.fill("Transcript plugin check " + file);
    await input.press("Enter");
    await expect(
      current.getByText("Transcript plugin check " + file, { exact: true }),
    ).toBeVisible();
    if (file === "remembered") {
      await expect(approval).toBeVisible({ timeout: 15000 });
      await approval
        .getByRole("button", { name: /Always allow|确认始终允许/ })
        .click();
    }
    if (file === "revoked") {
      await expect(approval).toBeVisible({ timeout: 15000 });
      await approval.getByRole("button", { name: /^Deny$|^拒绝$/ }).click();
    }
    await expect(
      current.getByText("Checked " + file + ".", { exact: true }).last(),
    ).toBeVisible({ timeout: 15000 });
    const content = await readFile(
      join(workspace, file + ".txt"),
      "utf8",
    ).catch(() => "");
    assert.equal(
      content.trim(),
      file === "revoked" ? "" : "Plugin rendering evidence",
    );
    if (file === "repeated") {
      const { remembered } = await call("toolsCatalog", "approvals");
      assert.equal(remembered.length, 1);
      await call("toolsManagement", "revokeApproval", { id: remembered[0].id });
    }
  }
  console.log("Always allow, reuse, revoke and deny passed");
  await yomni.locator(".approval-project-trigger:visible").last().click();
  const access = page.locator(".approval-mode-popover:visible").first();
  const choices = access.getByRole("menuitemradio");
  await appearance("light");
  await capture("access-light.png");
  await choices.first().press("Escape");
  await expect(access).toBeHidden();
  await yomni.locator(".approval-project-trigger:visible").last().click();
  await choices.last().click();
  const full = access
    .filter({ hasText: /Enable full access\?|确认开启完全访问/ })
    .last();
  await expect(full).toBeVisible();
  await capture("confirm-full.png");
  await full.getByRole("button", { name: /^Back$|^返回$/ }).click();
  await expect(choices.first()).toHaveAttribute("aria-checked", "true");
  await choices.nth(1).click();
  await expect(yomni.locator(".approval-project-trigger:visible").last()).toHaveAttribute("data-mode", "edit");
  await expect(access).toBeHidden();
  await input.fill("Transcript plugin check automatically");
  await input.press("Enter");
  await expect
    .poll(
      async () =>
        readFile(join(workspace, "automatic.txt"), "utf8").catch(() => ""),
      { timeout: 15000 },
    )
    .toContain("Plugin rendering evidence");
  await expect(approval).toBeHidden();
  // Wait for the final transcript to replace the streaming preview.
  await expect(current.locator(".yomni-agent-activity")).toHaveAttribute(
    "data-status",
    "complete",
    { timeout: 16000 },
  );
  const ready = current.getByText("Local file ready.", { exact: true });
  await expect(ready).toHaveCount(1);
  await expect(ready).toBeVisible();
  console.log(
    "Project edit mode applied the verified file change without a prompt",
  );
  const localReads = ["browser_create", "browser_get_tab_content", "browser_list", "browser_navigate", "browser_devtools", "glob_files", "terminal_list", "terminal_session"];
  await call("toolsManagement", "setLoadingMode", { tools: localReads, mode: "resident" });
  for (const name of localReads) {
    await input.fill("Local read check " + name);
    await input.press("Enter");
    const done = current.getByText("Read returned " + name + ".", { exact: true });
    await expect(done.or(approval).first()).toBeVisible({ timeout: 22000 });
    await expect(approval).toBeHidden();
    await expect(current.locator(".yomni-agent-activity")).toHaveAttribute("data-status", "complete");
    await expect(done).toHaveCount(1);
    await expect(done).toBeVisible();
    console.log("Automatic read passed", name);
  }
  await appearance("light");
  await input.fill("Browser action fixture");
  await input.press("Enter");
  const handoff = current.locator(".yomni-manual-browser");
  await expect(handoff).toBeVisible({ timeout: 18000 });
  await expect(handoff).toContainText("请在右侧浏览器中完成登录");
  await expect(handoff.locator("textarea,input")).toHaveCount(0);
  await handoff.scrollIntoViewIfNeeded();
  await capture("browser-action-light.png");
  await appearance("dark");
  await capture("browser-action-dark.png");
  await handoff.getByRole("button", { name: "完成登录" }).press("Enter");
  await expect(current.getByText("Browser step acknowledged.", { exact: true }).first()).toBeVisible({ timeout: 15000 });
  await expect(handoff).toHaveCount(0);
  console.log("User confirmed a manual browser step through the interaction plugin");
  if (process.env.YOMNI_TEST_PUBLIC_WEB === "1") {
    for (const name of ["web_fetch", "web_search"]) {
      await input.fill("Public reader check " + name);
      await input.press("Enter");
      const finished = current.getByText("Reader returned " + name + ".", { exact: true });
      await expect(finished.or(approval).first()).toBeVisible({ timeout: 60000 });
      await expect(approval).toBeHidden();
      await expect(finished).toBeVisible();
      console.log(name + " completed without an approval");
    }
  }
  const parentToolCallId = randomUUID();
  const child = await write(
    "createDelegate",
    project.id,
    {
      owner: "yomni.agents",
      mode: "foreground",
      parentSessionId: session,
      parentRunId: randomUUID(),
      parentToolCallId,
      agentId: "reviewer",
      agentName: "Reviewer",
    },
    { selection: { profileId: connection.id, model, reasoningEffort: "none" } },
  );
  const append = (id, message) =>
    write(
      "appendMessage",
      id,
      { id: randomUUID(), createdAt: new Date().toISOString(), ...message },
      project.id,
    );
  const readId = randomUUID();
  await append(child.id, { role: "user", content: "Review the file" });
  await append(child.id, {
    role: "assistant",
    content: "",
    toolCalls: [
      { id: readId, name: "filesystem_read", input: { path: "review.txt" } },
    ],
  });
  await append(child.id, {
    role: "tool",
    toolCallId: readId,
    content: "Plugin rendering evidence",
    outcome: "completed",
  });
  await append(child.id, {
    role: "assistant",
    content: "Review complete.",
    phase: "final_answer",
  });
  await append(session, { role: "user", content: "Delegate review" });
  await append(session, {
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: parentToolCallId,
        name: "agent_spawn",
        input: { task: "Review the file" },
      },
    ],
  });
  await append(session, {
    role: "tool",
    toolCallId: parentToolCallId,
    content: JSON.stringify({ child: { id: child.id } }),
    outcome: "completed",
  });
  await append(session, {
    role: "assistant",
    content: "Review delivered.",
    phase: "final_answer",
  });
  await page.reload();
  await page
    .locator(`.app-sidebar [data-sidebar-session="${session}"]:visible`)
    .last()
    .click();
  await expect(current.getByText("Review delivered.")).toBeVisible();
  await current.locator(".yomni-agent-activity-toggle").click();
  await current.locator(".delegation-task-entry button").click();
  const panel = page.locator(".child-conversation-panel:visible");
  await expect(panel.getByText("Review complete.")).toBeVisible();
  for (const selector of [
    ".yomni-agent-activity-toggle",
    ".yomni-agent-tool-group-toggle",
  ]) {
    const toggle = panel.locator(selector);
    if ((await toggle.getAttribute("aria-expanded")) !== "true")
      await toggle.click();
  }
  await expect(panel.locator(".yomni-tool-execution-summary")).toBeVisible();
  await capture("child.png");
  console.log("Child navigation and tool expansion passed");
  // Replay search and browser history without visiting any of the sources.
  const searchId = randomUUID(),
    browserId = randomUUID();
  const sources = ["guide", "design", "api", "examples"].map((name) => ({
    title: "Workspace " + name,
    source: name + ".example.org",
    url: "https://" + name + ".example.org/",
    snippet: "Saved excerpt from " + name + ".",
  }));
  const reads = sources.map(({ url }) => ({ id: randomUUID(), name: "web_fetch", input: { url } }));
  await append(session, {
    role: "user",
    content: "Review the workspace documentation.",
  });
  await append(session, {
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: searchId,
        name: "web_search",
        input: { query: "Workspace permissions" },
      },
      ...reads,
      {
        id: browserId,
        name: "browser_navigate",
        input: { url: sources[0].url },
      },
    ],
  });
  for (const [toolCallId, result] of [
    [
      searchId,
      {
        engine: "bing",
        query: "Workspace permissions",
        status: "ok",
        results: sources,
      },
    ],
    ...reads.map(({ id }, i) => [id, {
      ...sources[i], truncated: false,
      text: sources[i].snippet + "\n\n" + "You can read the project, check its permissions and inspect the tools in this workspace. ".repeat(7),
    }]),
    [browserId, { title: sources[0].title, url: sources[0].url }],
  ])
    await append(session, {
      role: "tool",
      toolCallId,
      content: JSON.stringify(result),
      outcome: "completed",
    });
  // Alternating summaries must not split consecutive search actions.
  const webActions = [
    { type: "search", queries: ["Workspace permissions", "Workspace design"] },
    { type: "openPage", url: sources[0].url },
    { type: "findInPage", pattern: "permissions", url: sources[1].url },
    { query: "Workspace examples" },
    {}, {},
  ];
  for (const [index, input] of webActions.entries()) {
    const id = randomUUID();
    await append(session, {
      role: "assistant", content: "", thinking: "Review step " + (index + 1),
      reasoning: { tokens: 51, durationMs: 450, estimated: false },
      toolCalls: [{ id, name: "cli.webSearch", input, executionOrigin: "codex-native" }],
    });
    await append(session, {
      role: "tool", toolCallId: id, outcome: "completed",
      content: index === 3 ? JSON.stringify({ results: sources.slice(0, 2) }) : "",
    });
  }
  await append(session, {
    role: "assistant",
    content: "Sources reviewed.",
    phase: "final_answer",
  });
  await page.reload();
  await page
    .locator('.app-sidebar [data-sidebar-session="' + session + '"]:visible')
    .last()
    .click();
  await expect(current.getByText("Sources reviewed.")).toBeVisible();
  for (const selector of [
    ".yomni-agent-activity-toggle",
    ".yomni-agent-tool-group-toggle",
    ".yomni-tool-execution-summary",
  ]) {
    const buttons = current.locator(selector);
    await expect(buttons.first()).toBeVisible();
    const summaries = selector === ".yomni-tool-execution-summary";
    if (summaries) {
      await expect(buttons).toHaveCount(10);
      await buttons.nth(2).evaluate((node) => node.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(350);
      await buttons.nth(1).hover();
      await expect(current.locator(".tool-timeline-earlier, .yomni-tool-source:visible, .yomni-decision-receipt")).toHaveCount(0);
      await capture("trace-hover.png");
      await appearance("dark");
      await buttons.nth(1).hover();
      await capture("trace-hover-dark.png");
    }
    for (const button of summaries ? [buttons.nth(5), buttons.first()] : (await buttons.all()).reverse()) {
      if ((await button.getAttribute("aria-expanded")) !== "true")
        await button.click();
    }
  }
  const results = current.locator(".yomni-agent-web-results");
  const reader = results.locator(".yomni-source-reader");
  await expect(reader).toContainText(sources[0].snippet);
  await expect(current.locator(".yomni-source-count").first()).toContainText(/4 (个来源|sources)/);
  await results.locator(".yomni-reader-toggle").press("Enter");
  await expect(results.locator(".yomni-reader-toggle")).toHaveAttribute("aria-expanded","false");
  await results.locator(".yomni-source-grid button").nth(1).click();
  await expect(reader).toContainText(sources[1].snippet);
  await reader.getByRole("button", { name: /Next source|下一条来源/ }).click();
  await expect(reader).toContainText(sources[2].snippet);
  await reader.getByRole("button", { name: /All sources|全部来源/ }).click();
  await expect(results.locator(".yomni-source-grid button")).toHaveCount(4);
  await current.locator(".yomni-browser-page summary").click();
  await expect(current.locator(".yomni-browser-page details")).toContainText(
    sources[0].url,
  );
  await reader.evaluate((node) => node.scrollIntoView({ block: "center" }));
  await capture("research.png");
  console.log("Search source switching and browser history passed");
  const summaries = current.locator(".yomni-tool-execution-summary");
  await summaries.first().click();
  await summaries.nth(5).click();
  await summaries.nth(1).click();
  const article = current.locator(".yomni-web-page").first();
  await expect(article).toContainText("Workspace guide");
  await expect(article.locator(".yomni-agent-document-body")).toContainText("Saved excerpt from guide");
  await article.evaluate(node => node.scrollIntoView({ block: "center" }));
  await capture("web-article.png");
  await article.getByRole("button", { name: /^展开$|^Expand$/ }).click();
  await expect(article).toHaveClass(/expanded/);
  await summaries.nth(1).click();
  const nativeSearch = summaries.nth(6);
  await expect(nativeSearch).toContainText("Workspace permissions");
  await nativeSearch.click();
  await expect(current.locator(".native-web-queries li")).toHaveCount(2);
  await expect(current.locator(".native-web-note")).toBeVisible();
  await nativeSearch.evaluate(node => node.scrollIntoView({ block: "center" }));
  await capture("native-search.png");
  await nativeSearch.click();
  await expect(summaries.nth(8)).toContainText("permissions");
  await summaries.nth(9).click();
  await expect(current.locator(".yomni-agent-web-results:visible").last()).toContainText("Saved excerpt from guide");
  await summaries.nth(9).click();
  const thought = current.locator(".yomni-agent-reasoning > button");
  await expect(thought).toHaveCount(1);
  await expect(thought).not.toContainText(/token|秒|second/i);
  await thought.press("Enter");
  await expect(current.getByText("Review step 6", { exact: true })).toBeVisible();
  await thought.press("Enter");
  await expect(thought).toHaveAttribute("aria-expanded", "false");
  await current.locator(".yomni-agent-tool-group-toggle").click();
  await page.getByRole("button", { name: /Find in conversation|在对话中查找/ }).first().click();
  const searchBar = page.locator(".conversation-find-bar input:visible");
  await searchBar.fill("Review step 5");
  await expect(current.getByText("Review step 5", { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => CSS.highlights.get("yomni-history-search-match")?.size ?? 0)).toBeGreaterThan(0);
  await capture("find-summary.png");
  await searchBar.press("Escape");
  console.log("Grouped reasoning, native queries, recorded results and web article passed");

  assert.deepEqual(
    rendererErrors,
    [],
    "Renderer errors during transcript acceptance",
  );
} catch (error) {
  if (page && !page.isClosed()) {
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
    await writeFile(
      join(artifacts, "failure.txt"),
      await page.locator("body").innerText(),
    ).catch(() => {});
  }
  throw error;
} finally {
  server.close();
  await app.close();
}

async function respond(request, response) {
  if (request.method === "GET") {
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<title>Local reader</title><main>Browser fixture</main>");
    return;
  }
  let raw = "";
  for await (const chunk of request) raw += chunk;
  const body = JSON.parse(raw || "{}");
  const write = body.tools?.find(
    (tool) => tool.function?.name === "filesystem_create",
  );
  const last = body.messages?.at(-1);
  const ask = body.tools?.find(
    (tool) => tool.function?.name === "ask_user_question",
  );
  const answered =
    last?.role === "tool" && JSON.stringify(last).includes("Keep changes");
  const replay = JSON.stringify(
    body.messages?.findLast((m) => m.role === "user") ?? "",
  ).match(/Transcript plugin check (remembered|repeated|revoked)/)?.[1];
  const delta = {
    role: "assistant",
    content: replay
      ? "Checked " + replay + "."
      : answered
        ? "Answer recorded."
        : "Local file ready.",
  };
  const web = JSON.stringify(body.messages?.findLast((m) => m.role === "user") ?? "")
    .match(/Public reader check (web_fetch|web_search)/)?.[1];
  const readName = JSON.stringify(body.messages?.findLast(m => m.role === "user") ?? "").match(/Local read check (\w+)/)?.[1];
  const manual = JSON.stringify(body.messages?.findLast(m => m.role === "user") ?? "").includes("Browser action fixture");
  if (manual && last.role === "user" && ask) {
    delete delta.content;
    delta.tool_calls = [{
      index: 0, id: "call_" + randomUUID(), type: "function",
      function: {
        name: ask.function.name,
        arguments: JSON.stringify({ questions: [{
          browserAction: true, id: "manual", title: "请在右侧浏览器中完成登录",
          options: ["完成登录"], skippable: false,
        }] }),
      },
    }];
  } else if (manual && last.role === "tool") {
    delta.content = JSON.stringify(last.content).includes("完成登录") ? "Browser step acknowledged." : "Missing action response";
  } else if (readName) {
    if (last.role === "user" && body.tools?.some(tool => tool.function?.name === readName)) {
      const args = readName === "terminal_session" ? { action: "list" } :
        readName === "glob_files" ? { glob: "*.txt" } :
        readName === "browser_devtools" ? { action: "snapshot" } :
        ["browser_navigate","browser_create"].includes(readName) ?
          { url: "http://127.0.0.1:" + server.address().port + "/" + readName } : {};
      delete delta.content;
      delta.tool_calls = [{index:0, id:"call_"+randomUUID(),type:"function",function:{name:readName,arguments:JSON.stringify(args)}}];
    } else {
      const result = last.role === "tool" && JSON.stringify(last.content);
      const expected = readName === "terminal_list" ? /terminals/ :
        readName === "terminal_session" ? /sessions/ :
        readName === "glob_files" ? /automatic\.txt/ :
        readName === "browser_get_tab_content" || readName === "browser_devtools" ? /Browser fixture/ : /instanceId/;
      const ok = result && expected.test(result);
      if (!ok) console.log("Unexpected local fixture result", readName, result?.slice?.(0,300));
      delta.content = ok ? "Read returned " + readName + "." : "Unavailable";
    }
  } else if (web && process.env.YOMNI_TEST_PUBLIC_WEB === "1") {
    if (last.role === "user" && body.tools?.some((tool) => tool.function?.name === web)) {
      delete delta.content;
      delta.tool_calls = [{
        index: 0,
        id: "call_" + randomUUID(),
        type: "function",
        function: {
          name: web,
          arguments: JSON.stringify(web === "web_search"
            ? { query: "site:example.com Example Domain", maxResults: 1 }
            : { url: "https://example.com/", maxChars: 6000 }),
        },
      }];
    } else {
      const result = last.role === "tool" && JSON.stringify(last.content);
      const received = result && result.includes(web === "web_search" ? "engines" : "Example Domain");
      delta.content = received ? "Reader returned " + web + "." : "Reader unavailable";
    }
  } else if (
    last?.role === "user" &&
    ask &&
    JSON.stringify(last).includes("Transcript question check")
  ) {
    delete delta.content;
    delta.tool_calls = [
      {
        index: 0,
        id: "call_" + randomUUID(),
        type: "function",
        function: {
          name: ask.function.name,
          arguments: JSON.stringify({
            questions: [
              {
                id: "search",
                title: "搜索结果里，你想看到什么？",
                options: ["标题和命中片段", "只显示标题", "按项目分组"],
                allowOther: true,
                skippable: false,
              },
              {
                id: "review",
                title: "How should we proceed?",
                options: ["Keep changes", "Review again"],
                allowOther: false,
              },
            ],
          }),
        },
      },
    ];
  }
  if (
    last?.role === "user" &&
    write &&
    JSON.stringify(last).includes("Transcript plugin check")
  ) {
    delete delta.content;
    delta.tool_calls = [
      {
        index: 0,
        id: "call_" + randomUUID(),
        type: "function",
        function: {
          name: write.function.name,
          arguments: JSON.stringify({
            path: JSON.stringify(last).includes("automatically")
              ? "automatic.txt"
              : (replay ?? "review") + ".txt",
            content: "Plugin rendering evidence\n",
          }),
        },
      },
    ];
  }
  const id = "chatcmpl-" + randomUUID();
  const chunk = (delta, finish_reason) =>
    `data: ${JSON.stringify({ id, model: body.model, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(
    chunk(delta, null) +
      chunk({}, delta.tool_calls ? "tool_calls" : "stop") +
      "data: [DONE]\n\n",
  );
}
