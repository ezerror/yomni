import { _electron as electron, expect } from "@playwright/test";
import { enableDefaultAgent } from "./agent-runtime.mjs";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
const commit = execFileSync("git", ["rev-parse", "HEAD"], {
  encoding: "utf8",
}).trim();
const evidence = resolve("artifacts/luca-cave", `immersive-${Date.now()}`);
await mkdir(evidence, { recursive: true });
const data = await mkdtemp(join(tmpdir(), "modera-immersive-"));
let release, app, page;
let askNext = false;
let requests = 0;
const errors = [],
  checks = [];
const server = createServer(async (req, res) => {
  for await (const _ of req) {
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  requests++;
  if (askNext) {
    askNext = false;
    res.end(
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "question-fixture", type: "function", function: { name: "ask_user_question", arguments: JSON.stringify({ question: "选择下一步", options: ["继续", "换方向"] }) } }] }, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`,
    );
    return;
  }
  res.write(
    `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "合成过程：正在查询和整理资料。" } }] })}\n\n`,
  );
  await new Promise((done) => {
    release = done;
  });
  if (!res.destroyed)
    res.end(
      `data: ${JSON.stringify({ choices: [{ delta: { content: "## 小屋来信\n\n工作已完成，这是合成测试结果。\n\n- 第一项已完成\n- 第二项已完成\n\n```js\nconst answer = 42;\n```\n\n[参考资料](https://example.com)" } }] })}\n\ndata: [DONE]\n\n`,
    );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      ELECTRON_RENDERER_URL: "",
    },
  });
  page = await app.firstWindow();
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  await enableDefaultAgent(app, page);
  await page.evaluate(async () => {
    const ticket = await window.modera.plugins.prepareEnable(
      "modera.interaction",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "modera.interaction",
      null,
      true,
      ticket.value.token,
    );
  });
  await page.evaluate(async (baseUrl) => {
    const browserTicket = await window.modera.plugins.prepareEnable(
      "modera.browser",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "modera.browser",
      null,
      true,
      browserTicket.value.token,
    );
    const memoryTicket = await window.modera.plugins.prepareEnable(
      "modera.memory",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "modera.memory",
      null,
      true,
      memoryTicket.value.token,
    );
    const config = await window.modera.plugins.config(
      "modera.memory",
      null,
    );
    await window.modera.plugins.saveConfig({
      id: "modera.memory",
      projectId: null,
      revision: config.value.revision,
      overrides: { ...config.value.overrides, automaticLearning: false },
    });
    const ticket = await window.modera.plugins.prepareEnable(
      "modera.luca-stage",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "modera.luca-stage",
      null,
      true,
      ticket.value.token,
    );
    await window.modera.models.saveProfile({
      name: "Immersive fixture",
      protocol: "openai-chat",
      baseUrl,
      defaultModel: "fixture",
      models: ["fixture"],
      apiKey: "synthetic-test-only",
    });
  }, `http://127.0.0.1:${server.address().port}/v1`);
  await page.reload();
  await page.getByRole("button", { name: "切换侧栏", exact: true }).click();
  await page
    .locator(".panel-launcher")
    .getByRole("button", { name: /卢卡的小屋/ })
    .click();
  const frame = page.frameLocator("iframe[data-plugin-stage]");
  await expect(frame.locator("#scene")).toHaveAttribute("data-frames", /\d+/, {
    timeout: 30000,
  });
  await expect(
    page.locator(".panel-dock iframe[data-plugin-stage]"),
  ).toHaveCount(1);
  await frame.getByRole("button", { name: "回到小屋", exact: true }).click();
  await expect(
    frame.getByRole("button", { name: "移至侧边栏", exact: true }),
  ).toBeVisible();
  checks.push("draft scene mounted before first message");
  const url = await page
    .locator("iframe[data-plugin-stage]")
    .getAttribute("src");
  const guest = page.frames().find((frame) => frame.url() === url);
  await guest.evaluate(() => {
    window.__stageInstance = "preserved";
  });
  const settle = async () => {
    const before = await frame.locator("#scene").getAttribute("data-frames");
    await expect
      .poll(async () =>
        Number(await frame.locator("#scene").getAttribute("data-frames")),
      )
      .toBeGreaterThan(Number(before) + 12);
  };
  const isolation = await guest.evaluate(() => {
    let blocked = false;
    try {
      void parent.document;
    } catch {
      blocked = true;
    }
    return {
      blocked,
      require: typeof window.require,
      host: typeof window.modera,
      native: typeof window.moderaPlugin,
      origin: origin,
    };
  });
  assert.equal(isolation.blocked, true);
  assert.equal(isolation.require, "undefined");
  assert.equal(isolation.host, "undefined");
  checks.push("opaque sandbox cannot access host DOM or preload");
  const projectId = await page.evaluate(
    async () => (await window.modera.projects.list()).activeId,
  );
  assert.equal(
    (
      await page.evaluate(
        (id) => window.modera.conversations.list(id).then((result) => result.value),
        projectId,
      )
    ).length,
    0,
  );
  const input = page.getByRole("textbox", { name: "消息", exact: true });
  await input.fill("保留的草稿");
  await page.getByRole("button", { name: "收起输入", exact: true }).click();
  await expect(input).toBeHidden();
  await page.getByRole("button", { name: "展开输入", exact: true }).click();
  await expect(input).toHaveValue("保留的草稿");
  await frame.getByRole("button", { name: "移至侧边栏", exact: true }).click();
  await expect(
    page.locator(".panel-dock iframe[data-plugin-stage]"),
  ).toHaveCount(1);
  await expect(
    page.getByRole("tab", { name: "卢卡的小屋", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  assert.equal(await guest.evaluate(() => window.__stageInstance), "preserved");
  await expect(input).toHaveValue("保留的草稿");
  assert.equal(
    await page.locator("iframe[data-plugin-stage]").getAttribute("src"),
    url,
  );
  await settle();
  await page.screenshot({ path: resolve(evidence, "02-sidebar.png") });
  await frame.getByRole("button", { name: "回到小屋", exact: true }).click();
  assert.equal(await guest.evaluate(() => window.__stageInstance), "preserved");
  await expect(page.locator(".workspace")).toHaveClass(/immersive-stage/);
  checks.push("collapse and dock preserve draft and same iframe instance");
  await settle();
  await page.screenshot({ path: resolve(evidence, "01-home.png") });
  await input.fill("请整理一下资料");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(frame.locator(".log-lines")).toContainText("合成过程", {
    timeout: 20000,
  });
  await expect(frame.locator("#status")).toHaveText("正在认真思考");
  await frame.getByRole("button", { name: "移至侧边栏", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "停止", exact: true }),
  ).toBeVisible();
  await frame.getByRole("button", { name: "回到小屋", exact: true }).click();
  release?.();
  await expect(frame.getByRole("dialog")).toBeVisible({ timeout: 20000 });
  await expect(frame.locator(".letter-content")).toContainText(
    "const answer = 42",
  );
  await expect(input).toBeHidden();
  await settle();
  await frame.getByRole("button", { name: "复制全文", exact: true }).click();
  const clipboard = await app.evaluate(({ clipboard }) => clipboard.readText());
  assert.match(clipboard, /工作已完成/);
  await page.screenshot({ path: resolve(evidence, "03-letter.png") });
  await frame.getByRole("button", { name: "关闭信件", exact: true }).click();
  await expect(input).toBeVisible();
  await frame.getByRole("button", { name: "移至侧边栏", exact: true }).click();
  await frame.getByRole("button", { name: "回到小屋", exact: true }).click();
  const joystickSelector =
    'iframe[data-plugin-document="modera.memory.extract"]';
  const joystick = page.frameLocator(joystickSelector);
  await expect(
    joystick.getByRole("button", { name: "提取记忆", exact: true }),
  ).toHaveAttribute("title", /拉动摇杆/);
  await expect(joystick.locator(".lever-label")).toHaveCount(0);
  assert.equal((await page.locator(joystickSelector).boundingBox()).height, 96);
  checks.push(
    "memory joystick has hover help, no caption, and a compact 96px surface",
  );
  await expect(frame.getByRole("dialog")).toHaveCount(0);
  checks.push(
    "actual stream process; completed Markdown letter; clipboard; no duplicate popup on docking",
  );
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1000, 720),
  );
  await settle();
  await page.screenshot({ path: resolve(evidence, "04-compact.png") });
  await input.fill("验证停止");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(frame.locator("#status")).toHaveText("正在认真思考");
  await page.getByRole("button", { name: "收起输入", exact: true }).click();
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(frame.locator("#status")).toHaveText("已停止，休息一下");
  await expect(frame.getByRole("dialog")).toHaveCount(0);
  release?.();
  checks.push(
    "collapsed composer still cancels run; cancellation is not a success letter",
  );
  await page.getByRole("button", { name: "标准对话", exact: true }).click();
  await expect(page.locator("iframe[data-plugin-stage]")).toHaveCount(0);
  await expect(input).toBeVisible();
  await page.getByRole("button", { name: "卢卡的小屋", exact: true }).click();
  await expect(frame.locator("#scene")).toHaveAttribute("data-frames", /\d+/, {
    timeout: 30000,
  });
  await expect(frame.getByRole("dialog")).toHaveCount(0);
  checks.push(
    "standard mode restores; reopening does not pop historical result",
  );
  await page.getByRole("button", { name: "新对话", exact: true }).click();
  await expect(frame.locator(".log-lines")).not.toContainText("合成过程");
  await expect(
    frame.getByRole("button", { name: "✉ 信箱", exact: true }),
  ).toBeDisabled();
  await expect(frame.locator("#status")).toHaveText("卢卡正在享受小屋时光");
  await page.getByText("请整理一下资料", { exact: true }).click();
  await expect(frame.getByRole("dialog")).toHaveCount(0);
  await expect(frame.locator(".log-lines")).toContainText("验证停止");
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await expect(frame.locator("html")).toHaveClass(/dark/);
  await page.getByRole("button", { name: "展开输入", exact: true }).click();
  await settle();
  await page.screenshot({ path: resolve(evidence, "05-dark.png") });
  checks.push(
    "new conversation clears presentation; returning to history does not repop; dark palette applies",
  );
  askNext = true;
  await input.fill("请询问我的选择");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.locator(".stage-interactions")).toContainText(
    "选择下一步",
    { timeout: 20000 },
  );
  await expect(frame.locator("#status")).toHaveText("正在等你确认或继续");
  await page
    .locator(".stage-interactions")
    .getByText("继续", { exact: true })
    .click();
  const beforeAnswer = requests;
  await page.getByRole("button", { name: "提交回答", exact: true }).click();
  await expect(page.locator(".stage-interactions")).toHaveCount(0);
  await expect(frame.locator("#status")).toHaveText("正在认真思考");
  await expect.poll(() => requests).toBeGreaterThan(beforeAnswer);
  release?.();
  await expect(frame.getByRole("dialog")).toBeVisible({ timeout: 20000 });
  await frame.getByRole("button", { name: "关闭信件", exact: true }).click();
  checks.push(
    "existing interaction plugin remains actionable over immersive scene and resumes run after answer",
  );
  await frame.getByRole("button", { name: "移至侧边栏", exact: true }).click();
  await settle();
  await page.screenshot({ path: resolve(evidence, "06-compact-sidebar.png") });
  await page.getByRole("button", { name: "收起侧栏", exact: true }).click();
  await expect(frame.locator("#scene")).toHaveAttribute(
    "data-visible",
    "false",
  );
  const paused = await frame.locator("#scene").getAttribute("data-frames");
  await page.waitForTimeout(200);
  assert.equal(
    await frame.locator("#scene").getAttribute("data-frames"),
    paused,
  );
  await page.getByRole("button", { name: "切换侧栏", exact: true }).click();
  await expect(frame.locator("#scene")).toHaveAttribute("data-visible", "true");
  await settle();
  checks.push(
    "real shared panel launcher/tab; DOM move preserves browsing context; hidden panel pauses rendering",
  );
  await page.getByRole("button", { name: "新建面板", exact: true }).click();
  await page.getByRole("menuitem", { name: "浏览器", exact: true }).click();
  await expect(frame.locator("#scene")).toHaveAttribute(
    "data-visible",
    "false",
  );
  await expect(
    page.getByRole("tab", { name: "浏览器", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "卢卡的小屋", exact: true }).click();
  await expect(frame.locator("#scene")).toHaveAttribute("data-visible", "true");
  await settle();
  checks.push(
    "browser and Luca coexist as shared sidebar tabs; switching pauses and resumes Luca",
  );
  await page.evaluate(async () => {
    const target = document.querySelector(
      "iframe[data-plugin-stage]",
    ).contentWindow;
    for (const name of [
      "web_search",
      "file_write",
      "terminal_exec",
      "web_search",
      "web_search",
    ]) {
      target.postMessage(
        {
          type: "stage:presentation",
          contextId: "rapid",
          locale: "zh-CN",
          placement: "sidebar",
          composerHeight: 0,
          visible: true,
          activity: [],
          results: [],
          completionId: null,
          state: {
            phase: "tools",
            runId: "fixture",
            tools: [{ id: name, name, title: name }],
            theme: "dark",
          },
        },
        "*",
      );
      await new Promise((done) => setTimeout(done, 45));
    }
  });
  await expect(frame.locator("#scene")).toHaveAttribute(
    "data-activity",
    "search",
  );
  await expect(frame.locator("#scene")).toHaveAttribute(
    "data-transfer",
    "settled",
  );
  await expect(frame.locator("#scene")).toHaveAttribute(
    "data-position",
    "-0.35,-1.20",
  );
  await expect(frame.locator("#scene")).toHaveAttribute("data-moving", "false");
  checks.push(
    "rapid work changes end at latest workstation without walking back and forth",
  );
  await page.evaluate(async () => {
    const ticket = await window.modera.plugins.prepareEnable(
      "modera.luca-stage",
      null,
      false,
    );
    await window.modera.plugins.setEnabled(
      "modera.luca-stage",
      null,
      false,
      ticket.value.token,
    );
  });
  await expect(page.locator("iframe[data-plugin-stage]")).toHaveCount(0);
  await expect(input).toBeVisible();
  checks.push("disabling plugin restores normal chat and composer");
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(evidence, "report.json"),
    JSON.stringify(
      { commit, synthetic: true, checks, isolation, errors },
      null,
      2,
    ),
  );
  console.log(evidence);
} catch (error) {
  const stageDebug = await page
    ?.locator("iframe[data-plugin-stage]")
    .evaluate((element) => ({
      bounds: element.getBoundingClientRect().toJSON(),
      visible: element.checkVisibility(),
    }))
    .catch(() => null);
  const sceneDebug = await page
    ?.frameLocator("iframe[data-plugin-stage]")
    .locator("#scene")
    .evaluate((element) => ({
      data: { ...element.dataset },
      hidden: document.hidden,
      bounds: element.getBoundingClientRect().toJSON(),
    }))
    .catch(() => null);
  await page
    ?.screenshot({ path: resolve(evidence, "failure.png") })
    .catch(() => {});
  await writeFile(
    resolve(evidence, "failure.json"),
    JSON.stringify(
      { commit, error: String(error), checks, errors, stageDebug, sceneDebug },
      null,
      2,
    ),
  );
  throw error;
} finally {
  release?.();
  await app?.close();
  server.close();
}
