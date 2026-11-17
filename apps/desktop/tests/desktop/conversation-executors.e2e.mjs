import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, cp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { setupAdministrator, accountPage } from "./account-pages.mjs";

// Use the shipped plugin by default; explicit overrides support external compatibility checks.
const plugin =
  (process.env.YOMNI_EXECUTOR_PLUGIN) ||
  resolve("artifacts/product-plugins/agents");
const data = await mkdtemp(join(tmpdir(), "yomni-executors-"));
const artifacts = resolve("artifacts/desktop", `executors-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
const root = join(data, "fixture-plugins");
await mkdir(root);
await cp(
  resolve("artifacts/product-plugins/default-agent"),
  join(root, "default-agent"),
  { recursive: true },
);
await cp(
  resolve("artifacts/product-plugins/filesystem"),
  join(root, "filesystem"),
  { recursive: true },
);
await cp(resolve("artifacts/product-plugins/browser"), join(root, "browser"), {
  recursive: true,
});
const target = join(root, "agents");
await mkdir(target);
for (const name of ["package.json", "yomni-manifest.json", "dist"])
  await cp(join(plugin, name), join(target, name), { recursive: true });
const requests = [];
let releaseThought, releaseAnswer;
const thoughtGate = new Promise((resolve) => {
  releaseThought = resolve;
});
const answerGate = new Promise((resolve) => {
  releaseAnswer = resolve;
});
const server = createServer(async (request, response) => {
  if (request.url === "/browser-fixture") {
    response.setHeader("Content-Type", "text/html");
    response.end(
      "<html><title>Delegated browser</title><body><h1>Worker browser verified</h1></body></html>",
    );
    return;
  }
  let raw = "";
  for await (const chunk of request) raw += chunk;
  if (request.url === "/v1/models") {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
    return;
  }
  if (request.method !== "POST") {
    response.writeHead(404);
    response.end();
    return;
  }
  const body = JSON.parse(raw);
  requests.push(body);
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  const send = (delta, finish_reason = null) =>
    response.write(
      `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
    );
  // Exercise the real host tool path through the selected team's lead and child.
  const messages = body.messages ?? [];
  const child = messages.some(
    (message) =>
      typeof message.content === "string" &&
      message.content.includes("You are a delegated worker"),
  );
  const toolReplies = messages.filter((message) => message.role === "tool");
  if (child && !toolReplies.length) {
    send({ reasoning_content: "正在核查测试资料的结构与完整性。" });
    await thoughtGate;
    send(
      {
        tool_calls: [
          {
            index: 0,
            id: "child-read",
            type: "function",
            function: {
              name: "filesystem_read",
              arguments: JSON.stringify({ path: "." }),
            },
          },
        ],
      },
      "tool_calls",
    );
  } else if (child) {
    const actions = [
      [
        "browser_create",
        { url: `http://127.0.0.1:${server.address().port}/browser-fixture` },
      ],
      ["browser_get_tab_content", {}],
      ["browser_close", {}],
    ];
    if (toolReplies.length === 1) {
      send({ content: "已读取资料，正在整理核查结果。" });
      await answerGate;
    }
    const action = actions[toolReplies.length - 1];
    if (action)
      send(
        {
          tool_calls: [
            {
              index: 0,
              id: `child-browser-${toolReplies.length}`,
              type: "function",
              function: {
                name: action[0],
                arguments: JSON.stringify(action[1]),
              },
            },
          ],
        },
        "tool_calls",
      );
    else send({ content: "子任务已完成：已核查测试资料。" }, "stop");
  } else if (!toolReplies.length)
    send(
      {
        tool_calls: [
          {
            index: 0,
            id: "roles-call",
            type: "function",
            function: { name: "agent_roles", arguments: "{}" },
          },
        ],
      },
      "tool_calls",
    );
  else if (toolReplies.length === 1)
    send(
      {
        tool_calls: [
          {
            index: 0,
            id: "spawn-call",
            type: "function",
            function: {
              name: "agent_spawn",
              arguments: JSON.stringify({
                roleId: "reviewer",
                task: "只读检查测试资料",
                mode: "foreground",
              }),
            },
          },
        ],
      },
      "tool_calls",
    );
  else send({ content: "团队协作已完成。" }, "stop");
  // Both lead and child exceed the former implicit 500k cumulative token cap.
  response.write(
    `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 300000, completion_tokens: 20, total_tokens: 300020 } })}\n\n`,
  );
  response.end("data: [DONE]\n\n");
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let application;
let page;
try {
  application = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      YOMNI_TEST_DATA: data,
      YOMNI_TEST_CONVERSATION_FAULTS: "1",
      YOMNI_PLUGINS_DIR: root,
      ELECTRON_RENDERER_URL: "",
    },
  });
  page = await setupAdministrator(application, await accountPage(application), {
    username: "executor-test",
    password: "isolated-fixture-password",
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForFunction(() => !!window.yomni?.executors);
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeVisible({ timeout: 60000 });
  await application.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({
      response: 1,
      checkboxChecked: false,
    });
  });
  for (const id of [
    "yomni.default-agent",
    "yomni.filesystem",
    "yomni.browser",
    "yomni.agents",
  ]) {
    const result = await page.evaluate(async (id) => {
      const ticket = await window.yomni.plugins.prepareEnable(id, true);
      if (!ticket.ok) return ticket;
      return window.yomni.plugins.setEnabled(id, true, ticket.value.token);
    }, id);
    assert.equal(
      result.ok,
      true,
      `${id}: ${JSON.stringify(result)}; catalog: ${JSON.stringify(await page.evaluate(() => window.yomni.plugins.list("default").then((value) => ({ errors: value.errors, plugins: value.plugins.map((item) => ({ id: item.manifest.id, state: item.state, error: item.error })) }))))}`,
    );
  }
  const catalog = await page.evaluate(() =>
    window.yomni.executors.list("default"),
  );
  assert.equal(catalog.ok, true, JSON.stringify(catalog));
  assert.equal(catalog.value.items.length, 6, JSON.stringify(catalog));
  // Both project entry points share the application's active project.
  const projectChoices = page.getByRole("button", {
    name: "对话归属",
    exact: true,
  });
  await expect(projectChoices).toHaveCount(2);
  await expect(projectChoices.nth(0)).toHaveText("默认项目");
  await expect(projectChoices.nth(1)).toHaveText("默认项目");
  await projectChoices.nth(1).click();
  await page
    .getByRole("button", { name: "不在项目中工作", exact: true })
    .click();
  await expect(projectChoices.nth(0)).toHaveText("选择项目");
  await expect(projectChoices.nth(1)).toHaveText("选择项目");
  await expect(page.locator(".composer-project-options")).toHaveCount(0);
  await projectChoices.nth(0).click();
  await page
    .locator(".composer-project-options:visible")
    .getByRole("menuitem", { name: "默认项目", exact: true })
    .click();
  await expect(projectChoices.nth(0)).toHaveText("默认项目");
  await expect(projectChoices.nth(1)).toHaveText("默认项目");
  const chooser = page.getByRole("button", {
    name: "选择智能体或团队",
    exact: true,
  });
  await expect(chooser).toBeEnabled();
  await application.evaluate(({ ipcMain }) =>
    ipcMain.emit("yomni-test:fail-conversation-list"),
  );
  await page.evaluate(() =>
    window.dispatchEvent(new Event("yomni.conversations-changed")),
  );
  await expect(page.locator(".app-error")).toContainText("会话刷新失败");
  await expect(page.locator(".app-error")).not.toContainText(
    "Service call timed out",
  );
  await expect(page.locator(".app-error")).not.toContainText(
    "yomni.app-conversations",
  );
  await page.screenshot({
    path: join(artifacts, "conversation-refresh-error.png"),
  });
  await application.evaluate(({ ipcMain }) =>
    ipcMain.emit("yomni-test:recover-conversation-list"),
  );
  await page.getByRole("button", { name: "重新加载会话", exact: true }).click();
  await expect(page.locator(".app-error")).toHaveCount(0);

  await chooser.focus();
  await chooser.press("ArrowDown");
  await expect(
    page.getByRole("menuitem", { name: /^Yomni/ }).first(),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(chooser).toBeFocused();
  await chooser.click();
  await expect(page.getByText("研发团队", { exact: true })).toBeVisible();
  await expect(page.locator(".yomni-inline-choice-popover")).toHaveCSS(
    "clip-path",
    "none",
  );
  await page.screenshot({ path: join(artifacts, "welcome-light.png") });
  await page.getByText("研发团队", { exact: true }).click();
  await expect(chooser).toHaveText(/研发团队/);
  await expect(page.getByText("管理智能体与团队", { exact: true })).toHaveCount(
    0,
  );
  await chooser.click();
  await page.getByRole("menuitem", { name: "管理智能体", exact: true }).click();
  await expect(page.locator(".settings-nav")).toBeVisible();
  let settings;
  await expect
    .poll(
      () => {
        settings = application
          .context()
          .pages()
          .find(
            (p) =>
              p.url().startsWith("yomni-plugin-ui://") &&
              p.url().includes("settings.html"),
          );
        return !!settings;
      },
      { timeout: 30000 },
    )
    .toBe(true);
  settings.on("pageerror", (error) => errors.push(error.message));
  await expect(
    settings.getByRole("button", { name: "编辑代码审查员", exact: true }),
  ).toBeVisible({ timeout: 30000 });
  await expect
    .poll(() => settings.evaluate(() => window.innerWidth), { timeout: 15000 })
    .toBeGreaterThan(200);
  await settings.screenshot({
    path: join(artifacts, "settings-library-light.png"),
  });
  await settings
    .getByRole("button", { name: "编辑代码审查员", exact: true })
    .click();
  await settings
    .getByRole("textbox", { name: "名称", exact: true })
    .fill("我的审查员");
  await expect
    .poll(() =>
      settings.evaluate(() => localStorage.getItem("agents-settings-draft-v1")),
    )
    .toContain("我的审查员");
  await settings.reload();
  await expect(
    settings.getByRole("textbox", { name: "名称", exact: true }),
  ).toHaveValue("我的审查员");
  await settings
    .getByRole("button", { name: "智能体与团队", exact: true })
    .click();
  await expect(
    settings.getByRole("dialog", { name: "保留这次修改？" }),
  ).toBeVisible();
  await settings.getByRole("button", { name: "继续编辑", exact: true }).click();
  await settings
    .getByRole("button", { name: "图标：研究", exact: true })
    .click();
  await settings
    .getByRole("spinbutton", { name: "最大步数", exact: true })
    .fill("12");
  await settings
    .getByRole("combobox", { name: "工具范围", exact: true })
    .click();
  await settings
    .getByRole("option", { name: "继承当前可用工具", exact: true })
    .click();
  await settings.getByRole("button", { name: "保存更改", exact: true }).click();
  await expect(settings.getByRole("status")).toHaveText(
    "已保存，将在新会话中生效",
  );
  await settings
    .getByRole("button", { name: "为当前项目创建覆盖", exact: true })
    .click();
  await expect(
    settings.getByText("当前项目的独立配置", { exact: true }),
  ).toBeVisible();
  await settings
    .getByRole("button", { name: "移除项目覆盖", exact: true })
    .click();
  await settings.getByRole("button", { name: "确认", exact: true }).click();
  await expect(
    settings.getByText("个人配置，可在所有项目中使用", { exact: true }),
  ).toBeVisible();
  await settings.screenshot({
    path: join(artifacts, "manager-light.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "账户菜单", exact: true }).click();
  await page.getByRole("menuitem", { name: "外观", exact: true }).hover();
  await page.getByRole("menuitem", { name: "明暗模式", exact: true }).hover();
  await page.getByRole("menuitem", { name: "深色", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(settings.locator(".yomni-scope").first()).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await expect(
    settings.getByRole("textbox", { name: "名称", exact: true }),
  ).toHaveCSS("background-color", "rgb(37, 40, 48)");
  await settings.screenshot({
    path: join(artifacts, "manager-dark.png"),
    fullPage: true,
  });
  await settings
    .getByRole("button", { name: "智能体与团队", exact: true })
    .click();
  await settings.screenshot({
    path: join(artifacts, "settings-library-dark.png"),
  });
  await settings
    .getByRole("button", { name: "编辑研发团队", exact: true })
    .click();
  await settings
    .getByRole("combobox", { name: "选择成员", exact: true })
    .fill("研究");
  await expect(
    settings.getByRole("option", { name: /研究助手/ }),
  ).toBeVisible();
  await settings.getByRole("option", { name: /研究助手/ }).click();
  await settings.keyboard.press("Escape");
  await settings.getByRole("button", { name: "保存更改", exact: true }).click();
  await expect(settings.getByRole("status")).toHaveText(
    "已保存，将在新会话中生效",
  );
  await settings.getByRole("combobox", { name: "模型", exact: true }).click();
  await expect(
    settings.getByRole("option", { name: "沿用会话模型", exact: true }),
  ).toBeVisible();
  await settings.screenshot({ path: join(artifacts, "model-menu-dark.png") });
  await settings.keyboard.press("Escape");
  await settings
    .getByRole("button", { name: "智能体与团队", exact: true })
    .click();
  await settings
    .getByRole("button", { name: "新建智能体", exact: true })
    .click();
  await settings
    .getByRole("textbox", { name: "名称", exact: true })
    .fill("测试研究员");
  await settings
    .getByRole("textbox", { name: "简介", exact: true })
    .fill("完整表单保存测试");
  await settings
    .getByRole("textbox", { name: "工作指令", exact: true })
    .fill("Read the project and summarize findings.");
  await settings.getByRole("button", { name: "保存更改", exact: true }).click();
  await expect(settings.getByRole("status")).toHaveText(
    "已保存，将在新会话中生效",
  );
  await settings
    .getByRole("button", { name: "归档智能体", exact: true })
    .click();
  await settings.getByRole("button", { name: "确认", exact: true }).click();
  await settings.getByRole("button", { name: "已归档", exact: true }).click();
  await expect(
    settings.getByRole("button", { name: "编辑测试研究员", exact: true }),
  ).toBeVisible();
  const saved = await settings.evaluate(() =>
    yomniPlugin.command.execute("yomni.agents.settings.read", {}),
  );
  assert.equal(
    saved.rows.find((row) => row.id === "reviewer").limits.maxSteps,
    12,
  );
  assert.equal(saved.rows.find((row) => row.id === "reviewer").icon, "book");
  // Reload the real shell; the selected team survives and settings does not open a panel.
  await page.reload();
  await expect(chooser).toHaveText(/研发团队/);
  await chooser.click();
  await expect(
    page.getByRole("menuitem", { name: /我的审查员/ }),
  ).toBeVisible();
  await expect(page.locator(".yomni-inline-choice-popover")).toHaveCSS(
    "clip-path",
    "none",
  );
  await page.screenshot({ path: join(artifacts, "welcome-dark.png") });
  await page.keyboard.press("Escape");

  const profile = await page.evaluate(
    (baseUrl) =>
      window.yomni.models.saveProfile({
        name: "Fixture",
        protocol: "openai-chat",
        baseUrl,
        defaultModel: "fixture-model",
        models: ["fixture-model"],
        apiKey: "test-key",
      }),
    `http://127.0.0.1:${server.address().port}/v1`,
  );
  await page.reload();
  await expect(
    page.getByRole("button", { name: "选择智能体或团队", exact: true }),
  ).toHaveText(/研发团队/);
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("请团队完成测试");
  await page.getByRole("textbox", { name: "消息", exact: true }).press("Enter");
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.yomni.conversations.list("default")))
          .value.length,
    )
    .toBeGreaterThan(0);
  const childEntry = page.getByRole("button", {
    name: "查看子智能体 我的审查员",
    exact: true,
  });
  await expect
    .poll(
      async () => {
        await page.evaluate(async () => {
          for (const approval of await window.yomni.approvals.list())
            await window.yomni.approvals.resolve(approval.id, true);
        });
        return childEntry.isVisible();
      },
      { timeout: 30000 },
    )
    .toBe(true);
  await expect(page.locator(".conversation-agent-identity").first()).toHaveText(
    /研发团队/,
  );
  await childEntry.click();
  const panel = page.locator(".child-conversation-panel");
  await expect(panel).toBeVisible();
  await expect(panel.locator(".yomni-agent-identity")).toHaveText(/我的审查员/);
  await expect(panel.locator(".yomni-agent-avatar")).toHaveAttribute(
    "data-icon",
    "book",
  );
  await expect(
    panel.getByText("正在核查测试资料的结构与完整性。", { exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: join(artifacts, "child-thinking-dark.png") });
  releaseThought();
  await expect
    .poll(
      async () => {
        for (const approval of await page.evaluate(() =>
          window.yomni.approvals.list(),
        ))
          await page.evaluate(
            (id) => window.yomni.approvals.resolve(id, true),
            approval.id,
          );
        return panel
          .getByText("已读取资料，正在整理核查结果。", { exact: true })
          .isVisible();
      },
      { timeout: 30000 },
    )
    .toBe(true);
  await page.reload();
  // Re-opening after streaming began must hydrate both prior thinking and current answer.
  await expect(childEntry).toBeVisible({ timeout: 30000 });
  await childEntry.click();
  await expect(
    panel.getByText("已读取资料，正在整理核查结果。", { exact: true }),
  ).toBeVisible();
  await expect(
    panel.getByText("正在核查测试资料的结构与完整性。", { exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: join(artifacts, "child-answer-dark.png") });
  releaseAnswer();
  const conversation = (
    await page.evaluate(() => window.yomni.conversations.list("default"))
  ).value.find((item) => !item.delegationSource).id;
  await expect
    .poll(
      async () => {
        await page.evaluate(async () => {
          for (const approval of await window.yomni.approvals.list())
            await window.yomni.approvals.resolve(approval.id, true);
        });
        const value = await page.evaluate(
          (id) => window.yomni.conversations.get(id),
          conversation,
        );
        return value.value?.run?.status;
      },
      { timeout: 60000 },
    )
    .toBe("completed");
  const snapshot = await page.evaluate(
    (id) => window.yomni.conversations.get(id),
    conversation,
  );
  assert.equal(snapshot.value.executionBinding.name, "研发团队");
  assert.equal(snapshot.value.executionBinding.icon, "users");
  await expect(panel.getByText(/子任务已完成：已核查测试资料。/)).toBeVisible();
  await page.screenshot({ path: join(artifacts, "child-completed-dark.png") });
  await page.getByRole("button", { name: "账户菜单", exact: true }).click();
  await page.getByRole("menuitem", { name: "外观", exact: true }).hover();
  await page.getByRole("menuitem", { name: "明暗模式", exact: true }).hover();
  await page.getByRole("menuitem", { name: "浅色", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(panel.getByText(/子任务已完成：已核查测试资料。/)).toBeVisible();
  assert.equal(
    await panel.evaluate(
      (element) => element.scrollWidth <= element.clientWidth + 1,
    ),
    true,
    "The child panel must not overflow horizontally",
  );
  await page.screenshot({ path: join(artifacts, "child-completed-light.png") });
  assert.deepEqual(snapshot.value.executionBinding.execution.limits, {});
  assert.ok(
    requests.some((request) =>
      JSON.stringify(request.messages).includes("actually delegate"),
    ),
  );
  assert.ok(
    requests.some(
      (request) =>
        JSON.stringify(request.messages).includes("Saved instructions") ||
        JSON.stringify(request.messages).includes("delegated worker"),
    ),
    "A real child model request must occur",
  );
  assert.ok(
    requests.some((request) =>
      JSON.stringify(request.messages).includes("delegate-report"),
    ) || snapshot.value.messages.some((message) => message.delegationReport),
    "The host must deliver the child report",
  );
  assert.ok(
    requests.some((request) =>
      (request.messages ?? []).some(
        (message) =>
          message.role === "tool" &&
          message.tool_call_id === "child-browser-2" &&
          message.content.includes("Worker browser verified"),
      ),
    ),
    "Worker must create and inspect a real browser page",
  );
  assert.deepEqual(errors, []);
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      { passed: true, requests: requests.length, data, conversation },
      null,
      2,
    ),
  );
  console.log(`Executor acceptance passed: ${artifacts}`);
} catch (error) {
  if (page) {
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
    await writeFile(
      join(artifacts, "failure.txt"),
      await page
        .locator("body")
        .innerText()
        .catch(() => ""),
    );
  }
  console.error(`Acceptance artifacts: ${artifacts}; isolated data: ${data}`);
  throw error;
} finally {
  releaseThought();
  releaseAnswer();
  await application?.close();
  await new Promise((resolve) => server.close(resolve));
}
