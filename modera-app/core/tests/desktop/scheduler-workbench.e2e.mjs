import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, access, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { enableDefaultAgent } from "./agent-runtime.mjs";

const data = await mkdtemp(join(tmpdir(), "modera-scheduler-workbench-"));
const artifacts = resolve("artifacts/desktop/scheduler-workbench");
await mkdir(artifacts, { recursive: true });
const server = createServer(async (request, response) => {
  for await (const _chunk of request) {
    /* Drain the request before replying. */
  }
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.end(
    "data: " +
      JSON.stringify({
        choices: [{ delta: { content: "Scheduled execution succeeded" } }],
      }) +
      "\n\ndata: [DONE]\n\n",
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const app = await electron.launch({
  args: ["--disable-gpu", resolve("core/tests/desktop/bootstrap.mjs")],
  env: {
    ...process.env,
    MODERA_TEST_DATA: data,
    MODERA_PLUGINS_DIR: bundledPluginPath(""),
    ELECTRON_RENDERER_URL: "",
  },
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await expect(page.locator(".workspace")).toBeVisible();
  await enableDefaultAgent(app, page);
  const profile = await page.evaluate(async (baseUrl) => {
    const result = await window.modera.models.saveProfile({
      name: "Scheduler fixture",
      protocol: "openai-chat",
      baseUrl,
      defaultModel: "test",
      models: ["test"],
      apiKey: "test-only",
    });
    return result;
  }, `http://127.0.0.1:${server.address().port}/v1`);
  const standalone = await page.evaluate(async () => {
    const one = await window.modera.conversations.create(null),
      two = await window.modera.conversations.create(null);
    if (!one.ok || !two.ok) throw Error("Independent draft creation failed");
    return [one.value, two.value];
  });
  assert.equal(standalone[0].projectId, "independent");
  assert.notEqual(standalone[0].id, standalone[1].id);
  await page.evaluate(async () => {
    const ticket = await window.modera.plugins.prepareEnable(
      "modera.scheduler",
      "default",
      true,
    );
    if (!ticket.ok) throw Error(JSON.stringify(ticket));
    const result = await window.modera.plugins.setEnabled(
      "modera.scheduler",
      "default",
      true,
      ticket.value.token,
    );
    if (!result.ok) throw Error(JSON.stringify(result));
  });
  const bar = page.getByRole("navigation", { name: "工作台导航" });
  await bar.getByRole("button", { name: "定时任务", exact: true }).click();
  await expect(page.locator(".mu-chat-app-sidebar")).toBeHidden();
  await expect(
    page.getByRole("button", { name: "切换侧边栏", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await expect(page.locator(".mu-chat-app-sidebar")).toBeVisible();
  await page.getByRole("button", { name: "前进", exact: true }).click();
  await expect(page.locator(".mu-chat-app-sidebar")).toBeHidden();
  await expect(
    page.locator(".plugin-workbench .plugin-frontend-surface"),
  ).toBeVisible();
  const inspect = (code) =>
    app.evaluate(async ({ webContents }, script) => {
      const guest = webContents
        .getAllWebContents()
        .find((item) => item.getURL().startsWith("df-plugin-ui:"));
      return guest ? guest.executeJavaScript(script) : null;
    }, code);
  await expect
    .poll(() => inspect("document.body.textContent"))
    .toContain("统一管理项目任务与独立任务");
  await expect
    .poll(() =>
      inspect(
        'getComputedStyle(document.querySelector(".scheduler-page")).paddingTop',
      ),
    )
    .toBe("30px");
  await inspect(
    'document.querySelector(".scheduler-scope-filter .mu-choice-trigger").click()',
  );
  await expect
    .poll(() => inspect('!!document.querySelector(".mu-choice-content")'))
    .toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 250)); // Let the popup's entry animation settle.
  const controlBounds = await inspect(
    '(() => { const trigger = document.querySelector(".scheduler-scope-filter .mu-choice-trigger").getBoundingClientRect(), popup = document.querySelector(".mu-choice-content").getBoundingClientRect(), tab = document.querySelector("[role=tab]").getBoundingClientRect(); return { trigger: trigger.width, popup: popup.width, delta: Math.abs(trigger.left-popup.left), tabHeight: tab.height }; })()',
  );
  assert.ok(
    controlBounds.trigger <= 200 &&
      Math.abs(controlBounds.popup - controlBounds.trigger) < 2 &&
      controlBounds.delta < 2 &&
      controlBounds.tabHeight <= 32,
    JSON.stringify(controlBounds),
  );
  await inspect(
    'document.querySelector(".mu-choice-content [role=option]").click()',
  );
  assert.equal(
    await inspect('document.querySelectorAll(".scheduler-card").length'),
    0,
  );
  await inspect(
    'Array.from(document.querySelectorAll("button")).find(button => button.textContent.includes("新建任务")).click()',
  );
  await expect
    .poll(() => inspect("document.body.textContent"))
    .toContain("每次启用新对话");
  await expect
    .poll(() =>
      inspect(
        'Array.from(document.querySelectorAll("[role=combobox]")).map(item => item.placeholder).join(" ")',
      ),
    )
    .toContain("不在项目中工作");
  await expect
    .poll(() => inspect("document.body.textContent"))
    .toContain("立即执行");
  await expect
    .poll(() => inspect("document.body.textContent"))
    .toContain("重复");
  await inspect(
    'Array.from(document.querySelectorAll(".mu-choice-field")).find(field => field.querySelector("label")?.textContent === "重复").querySelector(".mu-choice-trigger").click()',
  );
  await expect
    .poll(() =>
      inspect('document.querySelector(".mu-choice-content")?.textContent'),
    )
    .toContain("工作日");
  await inspect(
    'Array.from(document.querySelectorAll(".mu-choice-content [role=option]")).find(item => item.textContent === "每周").click()',
  );
  await expect
    .poll(() => inspect('!!document.querySelector(".scheduler-weekdays")'))
    .toBe(true);
  assert.equal(await inspect('document.querySelectorAll("select").length'), 0);
  assert.ok(
    (await inspect('document.querySelectorAll("[role=combobox]").length')) >= 3,
  );
  assert.ok(
    (await inspect('document.querySelectorAll("[role=tab]").length')) >= 6,
  );
  await inspect(
    'document.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true}))',
  );
  const selection = {
    profileId: profile.id,
    model: "test",
    reasoningEffort: "medium",
  };
  const action = (id, value) =>
    inspect(
      `window.moderaPlugin.action(${JSON.stringify(id)}, ${JSON.stringify(typeof value === "string" ? value : JSON.stringify(value))})`,
    );
  const tasks = async () =>
    (await inspect("window.moderaPlugin.snapshot()")).view.data.jobs;
  const create = async (fresh) =>
    action("create", {
      title: fresh ? "Fresh task" : "Reusable task",
      prompt: "Say hello",
      immediate: !fresh,
      at: new Date(Date.now() + 1500).toISOString(),
      selection,
      newConversationEachRun: fresh,
    });
  await create(false);
  await create(true);
  await expect
    .poll(
      async () =>
        (await tasks()).filter((job) => job.status === "completed").length,
      { timeout: 20000 },
    )
    .toBe(2);
  const first = await tasks();
  for (const job of first) {
    assert.equal(job.target.projectId, "independent");
    assert.equal(job.target.authorizationProjectId, "default");
    await action("edit", {
      id: job.id,
      title: job.title,
      prompt: job.prompt,
      at: new Date(Date.now() + 3600000).toISOString(),
      selection,
      newConversationEachRun: job.newConversationEachRun,
    });
    await action("runNow", job.id);
  }
  await expect
    .poll(
      async () =>
        (await tasks()).filter((job) => job.status === "completed").length,
      { timeout: 20000 },
    )
    .toBe(2);
  const second = await tasks();
  for (const job of second) {
    const previous = first.find((item) => item.id === job.id);
    if (job.newConversationEachRun)
      assert.notEqual(job.target.sessionId, previous.target.sessionId);
    else assert.equal(job.target.sessionId, previous.target.sessionId);
    const result = await page.evaluate(
      (id) => window.modera.conversations.get(id),
      job.target.sessionId,
    );
    assert.ok(result.ok);
    assert.equal(
      result.value.messages.filter((message) => message.role === "user").length,
      job.newConversationEachRun ? 1 : 2,
    );
  }
  const conversations = await page.evaluate(
    async () => (await window.modera.conversations.list("independent")).value,
  );
  assert.equal(conversations.length, 3);
  for (const conversation of [...conversations, ...standalone])
    await access(join(data, "conversation-workspaces", conversation.id));
  await page.evaluate(
    async ({ sessionId, selection }) => {
      const result = await window.modera.runs.start({
        projectId: "independent",
        sessionId,
        content: "Ordinary independent chat",
        selection,
      });
      if (!result.ok) throw Error(JSON.stringify(result));
    },
    { sessionId: standalone[0].id, selection },
  );
  await expect
    .poll(async () => {
      const result = await page.evaluate(
        (id) => window.modera.conversations.get(id),
        standalone[0].id,
      );
      return result.ok && result.value?.run?.status;
    })
    .toBe("completed");
  const sourceId = second[0].target.sessionId;
  for (const job of second) {
    const record = job.history.findLast((item) => item.outcome === "completed");
    assert.ok(
      record.startedAt && record.finishedAt && record.durationMs >= 0,
      JSON.stringify(record),
    );
    const conversation = (
      await page.evaluate(
        (id) => window.modera.conversations.get(id),
        job.target.sessionId,
      )
    ).value;
    assert.equal(conversation.scheduledSource.taskId, job.id);
    assert.equal(conversation.scheduledSource.owner, "modera.scheduler");
  }
  await inspect(
    `window.moderaPlugin.openConversation(${JSON.stringify(sourceId)})`,
  );
  await expect(page.locator(".workspace")).toBeVisible();
  const selectedScope = await page.evaluate(() =>
    window.modera.projects.list(),
  );
  assert.equal(selectedScope.activeId, "independent");
  await page.screenshot({
    path: join(artifacts, "scheduled-conversation-badge.png"),
  });
  await page.getByRole("button", { name: "定时任务触发", exact: true }).click();
  await expect
    .poll(() =>
      inspect('document.querySelector(".scheduler-detail")?.textContent'),
    )
    .toContain(second[0].title);
  await inspect(
    'Array.from(document.querySelectorAll(".scheduler-detail [role=tab]")).find(item => item.textContent.includes("执行记录")).click()',
  );
  await expect
    .poll(() =>
      inspect('document.querySelector(".scheduler-history")?.textContent'),
    )
    .toContain("耗时");
  await inspect('document.querySelector(".scheduler-history summary").click()');
  await expect
    .poll(() =>
      inspect('!!document.querySelector(".scheduler-history details[open]")'),
    )
    .toBe(true);
  await expect
    .poll(() =>
      inspect(
        '!!document.querySelector(".scheduler-history summary .scheduler-history-chat")',
      ),
    )
    .toBe(true);
  assert.equal(
    await inspect(
      'document.querySelector(".scheduler-detail").textContent.includes("查看最近执行对话")',
    ),
    false,
  );
  assert.equal(
    await inspect(
      'document.querySelector(".scheduler-detail").textContent.includes("任务信息")',
    ),
    true,
  );
  await inspect(
    'document.querySelector(".scheduler-detail-actions .mu-menu-trigger").click()',
  );
  await expect
    .poll(() =>
      inspect('document.querySelector(".mu-menu-panel")?.textContent'),
    )
    .toContain("编辑任务");
  await expect
    .poll(() =>
      inspect('document.querySelector(".mu-menu-panel")?.textContent'),
    )
    .toContain("移除任务");
  await inspect(
    'Array.from(document.querySelectorAll("[role=menuitem]")).find(item => item.textContent.includes("编辑任务")).click()',
  );
  await expect
    .poll(() => inspect("document.body.textContent"))
    .toContain("编辑任务");
  await inspect(
    'document.querySelector(".mu-dialog .mu-choice-trigger").click()',
  );
  await expect
    .poll(() =>
      inspect('!!document.querySelector(".mu-choice-content [role=option]")'),
    )
    .toBe(true);
  assert.equal(
    await inspect(
      'Number(getComputedStyle(document.querySelector(".mu-choice-content")).zIndex) > Number(getComputedStyle(document.querySelector(".mu-dialog")).zIndex)',
    ),
    true,
  );
  await inspect(
    'document.querySelector(".mu-choice-content [role=option]").click()',
  );
  await expect
    .poll(() => inspect('!document.querySelector(".mu-choice-content")'))
    .toBe(true);
  await inspect(
    'document.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true}))',
  );
  const schedulerGuest = await app.evaluate(
    ({ webContents }) =>
      webContents
        .getAllWebContents()
        .find((item) => item.getURL().startsWith("df-plugin-ui:"))?.id,
  );
  if (schedulerGuest) {
    const pixels = await app.evaluate(async ({ webContents }, id) => {
      const captured = await webContents.fromId(id).capturePage();
      return captured.isEmpty() ? null : captured.toPNG().toString("base64");
    }, schedulerGuest);
    if (pixels)
      await writeFile(
        join(artifacts, "task-detail.png"),
        Buffer.from(pixels, "base64"),
      );
  }
  await bar.getByRole("button", { name: "主页", exact: true }).click();
  await expect(
    bar.getByRole("button", { name: "定时任务", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".project-list")).not.toContainText("独立对话");
  await page.getByRole("button", { name: "新对话", exact: true }).click();
  await expect(page.locator(".composer-project-trigger")).toHaveText(
    "选择项目",
  );
  await page.locator(".composer-project-trigger").click();
  await expect(page.getByRole("dialog", { name: "对话归属" })).toContainText(
    "默认项目",
  );
  await page
    .locator(".composer-project-options")
    .getByRole("button", { name: "默认项目", exact: true })
    .click();
  await expect(page.locator(".composer-project-trigger")).toHaveText(
    "默认项目",
  );
  await expect(page.locator(".conversation-scope-trigger")).toHaveText(
    "最近对话",
  );
  await page.locator(".composer-project-trigger").click();
  await page
    .getByRole("button", { name: "不在项目中工作", exact: true })
    .click();
  await expect(page.locator(".composer-project-trigger")).toHaveText(
    "选择项目",
  );
  await page.locator(".conversation-scope-trigger").click();
  await page.getByRole("menuitem", { name: "未归属项目", exact: true }).click();
  await expect(page.locator(".conversation-scope-trigger")).toHaveText(
    "未归属项目",
  );
  await expect(page.locator(".conversation-list .conversation")).toHaveCount(4);
  await page.locator(".project-select").filter({ hasText: "默认项目" }).click();
  await expect(page.locator(".conversation-scope-trigger")).toHaveText(
    "默认项目",
  );
  await expect(page.locator(".conversation-list .conversation")).toHaveCount(0);
  await page.getByRole("button", { name: "新对话", exact: true }).click();
  await expect(page.locator(".composer-project-trigger")).toHaveText(
    "默认项目",
  );
  await page.locator(".conversation-scope-trigger").click();
  await page.getByRole("menuitem", { name: "最近对话", exact: true }).click();
  await expect(page.locator(".conversation-list .conversation")).toHaveCount(4);
  await expect(page.locator(".composer-project-trigger")).toHaveText(
    "选择项目",
  );
  await page.locator(".composer-project-trigger").click();
  await page.waitForTimeout(600); // Capture the settled morph, not its opening animation.
  const dimensions = await page.evaluate(() => {
    const trigger = document.querySelector(".composer-project-trigger"),
      option = document.querySelector(".composer-project-options button");
    return {
      triggerFont: getComputedStyle(trigger).fontSize,
      optionFont: getComputedStyle(option).fontSize,
      triggerIcon: trigger.querySelector("svg").getBoundingClientRect().width,
      optionIcon: option.querySelector("svg").getBoundingClientRect().width,
    };
  });
  assert.equal(dimensions.triggerFont, dimensions.optionFont);
  assert.equal(dimensions.triggerIcon, dimensions.optionIcon);
  await page.screenshot({
    path: join(artifacts, "independent-conversation.png"),
  });
  await page.locator(".composer-project-trigger").click();
  await bar.getByRole("button", { name: "定时任务", exact: true }).click();
  await expect
    .poll(() => inspect("document.body.textContent"))
    .toContain("统一管理项目任务与独立任务");
  assert.equal((await tasks()).length, 2);
  await bar.getByRole("button", { name: "主页", exact: true }).click();
  await expect(page.locator(".workspace")).toBeVisible();
  await expect(page.locator(".mu-chat-app-sidebar")).toBeVisible();
  console.log(
    "PASS: scheduler CSS, isolated directories, ordinary independent chat, reused/fresh scheduled conversations and cross-scope navigation",
  );
  await bar.getByRole("button", { name: "插件", exact: true }).click();
  await expect(page.locator(".plugins-workbench")).toBeVisible();
  await expect(
    page
      .locator(".plugins-workbench")
      .getByRole("tab", { name: "已安装", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".mu-chat-app-sidebar")).toBeHidden();
  await bar.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .locator(".settings-nav")
    .getByText("插件", { exact: true })
    .click();
  await expect(page.locator(".desktop-settings-ui")).toBeVisible();
  await expect(page.locator(".plugins-workbench")).toHaveCount(0);
  await expect(
    page
      .locator(".desktop-settings-ui")
      .getByRole("tab", { name: "已安装", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".settings-nav")).toBeVisible();
  console.log(
    "PASS: standalone plugins and original settings plugins both default to installed",
  );
} finally {
  await app.close();
  server.close();
}
