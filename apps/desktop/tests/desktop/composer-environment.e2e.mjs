import { _electron as electron, expect } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import {
  nativeContributionCall,
  nativeServiceCall,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const desktop = resolve(import.meta.dirname, "../..");
const artifacts = join(
  desktop,
  "artifacts/desktop",
  `composer-environment-${Date.now()}`,
);
const profile = join(artifacts, "profile");
const projectPath = join(artifacts, "project");
const otherProjectPath = join(artifacts, "other-project");
const modeDelay = 240;
await mkdir(profile, { recursive: true });
await mkdir(projectPath);
await mkdir(otherProjectPath);
const config = parse(
  await readFile(join(desktop, "config/default.yml"), "utf8"),
);
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
const configFile = join(artifacts, "fixture.yml");
await writeFile(configFile, stringify(config));
const plugins =
  process.env.YOMNI_E2E_PLUGINS ?? (await prepareBundledPlugins());
const env = {
  ...process.env,
  YOMNI_DATA_DIR: profile,
  YOMNI_TEST_DATA: profile,
  YOMNI_TEST_COMPOSER_MODE_DELAY_MS: String(modeDelay),
  YOMNI_DEFAULT_CONFIG: configFile,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_CONFIG",
  "YOMNI_DEV_BRIDGE_DIR",
])
  delete env[key];

const app = await electron.launch({
  args: [join(desktop, "tests/desktop/bootstrap.mjs")],
  cwd: desktop,
  env,
});
try {
  const page = await workbenchPage(app);
  const call = (alias, method, input) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  const capture = async (name) => {
    await page.mouse.move(520, 80);
    await page.waitForTimeout(350);
    await page.screenshot({
      path: join(artifacts, `${name}.png`),
      animations: "disabled",
      caret: "hide",
    });
  };
  const open = (sessionId) =>
    page.evaluate((id) => {
      window.dispatchEvent(
        new CustomEvent("yomni.workbench.open-conversation", {
          detail: { sessionId: id },
        }),
      );
    }, sessionId);
  const bar = page.locator(".conversation-tab-topbar:visible, .composer-project-bar:visible").filter({ has: page.locator(".composer-project-trigger") });
  const chooser = page.locator(".yomni-composer-mode-picker:visible");
  const background = page.locator(".conversation-background-menu");
  const backgroundButton = background.getByRole("button", { name: "切换背景" });
  const scope = (label) =>
    page.getByRole("menuitem", { name: label, exact: true });
  const choose = async (label) => {
    await chooser.click();
    await scope(label).click();
    await expect(chooser).toHaveAccessibleName(`知识库 · ${label}`);
  };
  const options = page.getByRole("button", {
    name: "添加与输入选项",
    exact: true,
  });
  const modeMenu = page.locator(".composer-utility-popover");
  const modeEntry = modeMenu.getByRole("button", {
    name: "知识库",
    exact: true,
  });
  const transitions = [];
  const checkTransition = async (label, expectedModes, action, closing) => {
    await page.evaluate(() => {
      const findToolbar = () =>
        document.querySelector(".composer .yomni-prompt-input-toolbar");
      const findBook = (toolbar) =>
        toolbar?.querySelector(".yomni-composer-mode-picker");
      const findModes = (toolbar) => [
        ...(toolbar?.querySelectorAll(
          '.yomni-composer-mode-icon[role="img"]',
        ) ?? []),
      ];
      const toolbar = findToolbar();
      const book = findBook(toolbar);
      const initialMode = findModes(toolbar)[0];
      const initialModeX = initialMode?.getBoundingClientRect().x;
      const initialX = book?.getBoundingClientRect().x;
      const samples = [];
      const start = performance.now();
      let frame;
      const capture = (source) => {
        const currentToolbar = findToolbar();
        const currentBook = findBook(currentToolbar);
        const modes = findModes(currentToolbar);
        const modeX = modes[0]?.getBoundingClientRect().x;
        const background = document.querySelector(
          ".conversation-background-menu",
        );
        const x = currentBook?.getBoundingClientRect().x;
        samples.push({
          ms: Math.round(performance.now() - start),
          source,
          activeModes: modes.map((mode) => mode.getAttribute("aria-label")),
          sameMode: modes[0] === initialMode,
          modeShift:
            modeX !== undefined && initialModeX !== undefined
              ? Math.abs(modeX - initialModeX)
              : null,
          sameToolbar: currentToolbar === toolbar,
          sameBook: currentBook === book,
          hasBook: !!currentBook,
          backgroundOpacity: background
            ? Number(getComputedStyle(background).opacity)
            : 0,
          bookShift:
            x !== undefined && initialX !== undefined
              ? Math.abs(x - initialX)
              : null,
        });
      };
      const draw = () => {
        capture("frame");
        frame = requestAnimationFrame(draw);
      };
      const observer = new MutationObserver(() => capture("mutation"));
      observer.observe(toolbar, { childList: true, subtree: true });
      capture("start");
      frame = requestAnimationFrame(draw);
      window.finishComposerTransition = () => {
        observer.disconnect();
        cancelAnimationFrame(frame);
        capture("end");
        return samples;
      };
    });
    let samples;
    try {
      await action();
      await page.waitForTimeout(modeDelay * 2);
    } finally {
      samples = await page.evaluate(() => window.finishComposerTransition());
      transitions.push({ label, samples });
      await writeFile(
        join(artifacts, "toolbar-transitions.json"),
        JSON.stringify(transitions, null, 2),
      );
    }
    expect(
      samples.filter((sample) => sample.source === "frame").length,
    ).toBeGreaterThan(5);
    expect(
      samples.filter(
        (sample) => !sample.sameToolbar || sample.backgroundOpacity !== 0,
      ),
    ).toEqual([]);
    const bookPresence = samples.map((sample) => Number(sample.hasBook));
    expect(
      bookPresence.every(
        (value, index) => index === 0 || value <= bookPresence[index - 1],
      ),
    ).toBe(true);
    expect(bookPresence[0]).toBe(1);
    expect(bookPresence.at(-1)).toBe(closing === "knowledge" ? 0 : 1);
    expect(
      samples.filter(
        (sample) =>
          sample.activeModes.length > 1 ||
          (expectedModes.length === 1 &&
            (!sample.sameMode ||
              sample.modeShift === null ||
              sample.modeShift > 1)) ||
          (sample.hasBook && !sample.sameBook),
      ),
    ).toEqual([]);
    const finalShift = samples.at(-1).bookShift;
    expect(
      samples.filter((sample) => {
        if (!sample.hasBook) return false;
        const expectedShift =
          closing === "mode" && !sample.activeModes.length ? finalShift : 0;
        return Math.abs(sample.bookShift - expectedShift) > 1;
      }),
    ).toEqual([]);
    const actualModes = samples
      .map((sample) => sample.activeModes[0] ?? null)
      .filter((mode, index, modes) => index === 0 || mode !== modes[index - 1]);
    expect(actualModes).toEqual(expectedModes);
  };
  const openKnowledge = async (active) => {
    await options.click();
    await expect(modeEntry).toHaveAttribute("aria-pressed", String(active));
    await modeEntry.click();
  };

  await expect(bar.locator(".composer-environment-trigger")).toBeVisible({
    timeout: 45000,
  });
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await page.reload();
  await expect(bar.locator(".composer-environment-trigger")).toBeVisible({
    timeout: 45000,
  });
  await bar.locator(".composer-environment-trigger").click();
  await expect(
    page.locator('[data-plugin-environment="yomni.worktrees.environment"]'),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await call("projectOperations", "importDirectory", {
    path: projectPath,
    displayName: "Knowledge environment fixture",
  });
  const projectId = (await call("projects", "snapshot")).snapshot.activeId;
  await page.mouse.move(520, 80);
  await expect(background).toHaveCSS("opacity", "0");
  await backgroundButton.hover();
  await expect(background).toHaveCSS("opacity", "1");
  await backgroundButton.click();
  await expect(page.getByRole("menu", { name: "切换背景" })).toBeVisible();
  await scope("无背景").click();
  await page.mouse.move(520, 80);
  await expect(background).toHaveCSS("opacity", "0");
  await backgroundButton.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(backgroundButton).toBeFocused();
  await expect(background).toHaveCSS("opacity", "1");
  const knowledgeAction = (id, value) =>
    page.evaluate(
      ({ id, value, projectId }) =>
        window.yomniPlatform.ui.uiRequest({
          id: "yomni.knowledge.workbench",
          projectId,
          sessionId: "",
          locale: "zh-CN",
          action: { id, value: JSON.stringify(value) },
        }),
      { id, value, projectId },
    );
  await knowledgeAction("createLibrary", { area: "project", name: "示例资料" });
  await knowledgeAction("import", {
    title: "Example.md",
    content: "fixture code windchime",
  });
  await expect(chooser).toHaveCount(0);
  await capture("knowledge-off-by-default");
  await expect(bar.getByRole("button", { name: /知识库/ })).toHaveCount(0);
  await options.click();
  await expect(modeEntry).toHaveClass(/yomni-composer-mode-menu-item/);
  await capture("knowledge-and-workflow-menu-light");
  await modeEntry.press("Enter");
  await expect(scope("当前项目全部知识库")).toBeVisible();
  await expect(scope("不使用知识库")).toHaveCount(0);
  await expect(scope("全部知识库")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(scope("当前项目全部知识库")).not.toBeVisible();
  await expect(options).toBeFocused();
  await expect(chooser).toHaveCount(0);

  await openKnowledge(false);
  await scope("全部知识库").click();
  await expect(chooser).toHaveAccessibleName("知识库 · 全部知识库");
  await expect(chooser).toHaveAttribute("data-icon-only", "true");
  await expect(chooser).toHaveAttribute("data-active", "true");
  await expect(chooser).toHaveAttribute("data-badge", "layers");
  await expect(chooser).toHaveText("");
  await chooser.hover();
  await expect(
    page
      .locator(".yomni-tooltip:visible")
      .filter({ hasText: "知识库 · 全部知识库" }),
  ).toBeVisible();
  await choose("当前项目全部知识库");
  await expect(chooser).toHaveAttribute("data-badge", "folder");
  await choose("共享全部知识库");
  await expect(chooser).toHaveAttribute("data-badge", "users");
  await chooser.click();
  await scope("项目").press("ArrowRight");
  await scope("示例资料").click();
  await expect(chooser).toHaveAccessibleName("知识库 · 示例资料");
  await expect(chooser).toHaveAttribute("data-badge", "circle-dot");

  await call("projectOperations", "importDirectory", {
    path: otherProjectPath,
    displayName: "Other knowledge fixture",
  });
  const projectTrigger = bar.locator(".composer-project-trigger");
  await expect(projectTrigger).toBeVisible();
  if (
    !(await projectTrigger.textContent()).includes("Other knowledge fixture")
  ) {
    await projectTrigger.click();
    await scope("Other knowledge fixture").click();
  }
  await expect(chooser).toHaveCount(0);
  await projectTrigger.click();
  await scope("Knowledge environment fixture").click();
  await expect(projectTrigger).toContainText("Knowledge environment fixture");
  await openKnowledge(false);
  await scope("全部知识库").click();

  const catalog = () => call("workflowQuery", "catalog", { args: [] });
  const before = (await catalog()).map((session) => session.id);
  await resizeNativeWorkbench(app, page, 760, 720);
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await expect(page.locator(".desktop-appearance").first()).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await expect(chooser).toHaveAccessibleName("知识库 · 全部知识库");
  await expect
    .poll(async () => (await chooser.boundingBox()).width)
    .toBeLessThanOrEqual(28);
  await chooser.click();
  await expect(scope("当前项目全部知识库")).toBeVisible();
  await capture("knowledge-menu-dark-narrow");
  await scope("全部知识库").press("Escape");
  await expect(scope("当前项目全部知识库")).not.toBeVisible();
  await nativeServiceCall(page, "appearance", "setMode", { mode: "light" });
  await resizeNativeWorkbench(app, page, 1180, 820);
  await expect(page.locator(".desktop-appearance").first()).toHaveAttribute(
    "data-theme",
    "light",
  );
  await capture("knowledge-before-first-message");

  let midRunStarted = false;
  const results = new Map();
  const prompts = [
    "First scope fixture",
    "Running scope fixture",
    "Next scope fixture",
  ];
  const release = Promise.withResolvers();
  const modelServer = createServer(async (request, response) => {
    if (request.method === "GET") {
      response.end(JSON.stringify({ data: [{ id: "fixture" }] }));
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const user = body.messages.findLast((message) => message.role === "user");
    const turn = prompts.findIndex((prompt) =>
      JSON.stringify(user?.content ?? "").includes(prompt),
    );
    const callId = `knowledge-fixture-${turn}`;
    const toolResult = body.messages.find(
      (message) => message.role === "tool" && message.tool_call_id === callId,
    );
    if (toolResult) results.set(turn, toolResult.content);
    if (turn === 1 && !toolResult) {
      midRunStarted = true;
      await release.promise;
    }
    const delta =
      toolResult || turn < 0
        ? { content: `Lookup finished ${turn}` }
        : {
            tool_calls: [
              {
                index: 0,
                id: callId,
                type: "function",
                function: {
                  name: "knowledge_search",
                  arguments: JSON.stringify({ query: "fixture" }),
                },
              },
            ],
          };
    response.write(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: toolResult || turn < 0 ? "stop" : "tool_calls" }] })}\n\n`,
    );
    response.end("data: [DONE]\n\n");
  });
  await new Promise((done) => modelServer.listen(0, "127.0.0.1", done));
  try {
    const saved = await call("modelOperations", "save", {
      name: "Environment run fixture",
      protocol: "openai-chat",
      baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
      apiKey: "fixture",
      defaultModel: "fixture",
      models: ["fixture"],
      enabled: true,
    });
    await call("modelOperations", "setDefault", {
      selection: {
        profileId: saved.id,
        model: "fixture",
        reasoningEffort: "none",
      },
    });
    const input = page.getByRole("textbox", { name: "消息", exact: true });
    await expect(input).toBeEditable();
    const send = async (turn) => {
      await input.fill(prompts[turn]);
      await input.press("Enter");
    };
    const stopped = page
      .locator(".composer")
      .getByRole("button", { name: "停止", exact: true });
    const finish = async (turn) => {
      const approval = page.getByRole("region", { name: "工具执行确认" });
      const completed = page.getByText(`Lookup finished ${turn}`, {
        exact: true,
      });
      await expect(approval.or(completed).first()).toBeVisible({
        timeout: 30000,
      });
      if (await approval.isVisible())
        await approval.getByRole("button", { name: /^允许(?:本次)?$/ }).click();
      await expect(completed).toBeVisible({ timeout: 30000 });
      await expect(stopped).not.toBeVisible({ timeout: 30000 });
    };
    await expect
      .poll(async () => (await catalog()).map((item) => item.id))
      .toEqual(before);
    const goal = page.getByRole("img", { name: "目标", exact: true });
    const workflow = page.getByRole("img", { name: "工作流", exact: true });
    const dismissGoal = page.getByRole("button", {
      name: "移除模式 · 目标",
      exact: true,
    });
    const dismissWorkflow = page.getByRole("button", {
      name: "移除模式 · 工作流",
      exact: true,
    });
    const dismissKnowledge = page.getByRole("button", {
      name: "关闭知识库",
      exact: true,
    });
    await expect(goal).toHaveCount(0);
    await expect(workflow).toHaveCount(0);
    await options.click();
    await modeMenu.getByRole("button", { name: "目标", exact: true }).click();
    await expect(goal).toBeVisible();
    await expect(goal).toHaveText("");
    await expect(chooser).toBeVisible();
    await capture("goal-icon-light");
    const selectMode = async (label, expected) => {
      await options.click();
      await modeMenu.getByRole("button", { name: label, exact: true }).click();
      await expect(expected).toBeVisible();
    };
    await checkTransition("goal to workflow", ["目标", "工作流"], () =>
      selectMode("工作流", workflow),
    );
    await checkTransition("workflow to goal", ["工作流", "目标"], () =>
      selectMode("目标", goal),
    );
    await checkTransition("goal to workflow again", ["目标", "工作流"], () =>
      selectMode("工作流", workflow),
    );
    await expect(goal).toHaveCount(0);
    await expect(workflow).toBeVisible();
    await expect(workflow).toHaveText("");
    await expect(dismissWorkflow).toHaveCSS("opacity", "0");
    await checkTransition(
      "dismiss workflow directly",
      ["工作流", null],
      async () => {
        await workflow.hover();
        await expect(dismissWorkflow).toHaveCSS("opacity", "1");
        await page.screenshot({
          path: join(artifacts, "workflow-icon-close.png"),
          caret: "hide",
        });
        await dismissWorkflow.click();
        await expect(workflow).toHaveCount(0);
      },
      "mode",
    );
    await selectMode("目标", goal);
    await checkTransition(
      "dismiss goal with keyboard",
      ["目标", null],
      async () => {
        await goal.focus();
        await page.keyboard.press("Tab");
        await expect(dismissGoal).toBeFocused();
        await expect(dismissGoal).toHaveCSS("opacity", "1");
        await page.keyboard.press("Enter");
        await expect(goal).toHaveCount(0);
        await expect(options).toBeFocused();
      },
      "mode",
    );
    await selectMode("工作流", workflow);
    await checkTransition(
      "knowledge changes while workflow stays enabled",
      ["工作流"],
      () => choose("共享全部知识库"),
    );
    await checkTransition(
      "knowledge returns to all libraries",
      ["工作流"],
      () => choose("全部知识库"),
    );
    await expect(chooser).toHaveAccessibleName("知识库 · 全部知识库");
    await capture("knowledge-with-workflow");
    await send(0);
    await finish(0);
    await expect.poll(() => results.get(0)).toContain("windchime");
    const session = (await catalog()).find(
      (item) => item.projectId === projectId && !before.includes(item.id),
    );
    if (!session)
      throw new Error("Expected the first send to save the draft conversation");

    await resizeNativeWorkbench(app, page, 760, 720);
    await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
    await expect(page.locator(".desktop-appearance").first()).toHaveAttribute(
      "data-theme",
      "dark",
    );
    await send(1);
    await expect(stopped).toBeVisible();
    await expect.poll(() => midRunStarted).toBe(true);
    await chooser.click();
    await expect(
      page.getByText("更改从下一轮生效", { exact: true }),
    ).toBeVisible();
    await capture("knowledge-menu-during-run");
    await checkTransition(
      "knowledge changes during a run",
      ["工作流"],
      async () => {
        await scope("共享全部知识库").click();
        await expect(chooser).toHaveAttribute("data-badge", "users");
      },
    );
    await expect(stopped).toBeVisible();
    await expect(bar).toHaveCount(0);
    await expect(workflow).toBeVisible();
    const toolbar = page.locator(
      ".composer .yomni-prompt-input-toolbar:visible",
    );
    await expect
      .poll(async () => {
        const left = (await toolbar.boundingBox()).x;
        return (await options.boundingBox()).x - left;
      })
      .toBeLessThanOrEqual(2);
    await capture("knowledge-edit-during-run");
    await expect(dismissWorkflow).toBeDisabled();
    await checkTransition(
      "dismiss knowledge during a run",
      ["工作流"],
      async () => {
        await chooser.hover();
        await expect(dismissKnowledge).toHaveCSS("opacity", "1");
        await dismissKnowledge.click();
        await expect(chooser).toHaveCount(0);
      },
      "knowledge",
    );
    await expect(stopped).toBeVisible();
    await expect(workflow).toBeVisible();
    release.resolve();
    await finish(1);
    await expect.poll(() => results.get(1)).toContain("windchime");
    await send(2);
    await finish(2);
    await expect.poll(() => results.get(2)).toContain("此对话未启用知识库");
    await page.reload();
    await expect(page.locator(".yomni-workspace-sidebar")).toBeVisible();
    await open(session.id);
    await expect(
      page.getByText("Lookup finished 2", { exact: true }),
    ).toBeVisible();
    await expect(chooser).toHaveCount(0);
    await expect(workflow).toBeVisible();
    await capture("knowledge-restored-with-workflow");
  } finally {
    release.resolve();
    modelServer.closeAllConnections();
    await new Promise((done) => modelServer.close(done));
  }
  console.log(`Composer environment acceptance passed. Evidence: ${artifacts}`);
} finally {
  await app.close();
}
