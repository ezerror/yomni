import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "modera-subagents-desktop-"));
const artifacts = resolve("artifacts/desktop/subagents");
await mkdir(artifacts, { recursive: true });
const errors = [];
const requests = [];
let hold = false;
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const input = JSON.parse(body);
  requests.push(input);
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  const send = (delta) =>
    response.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
  const child = input.messages.some(
    (message) =>
      message.role === "user" &&
      ["child-e2e-task", "child-hold-task"].includes(message.content),
  );
  if (child) {
    if (input.messages.some((message) => message.content === "child-hold-task"))
      return;
    await new Promise((done) => setTimeout(done, 400));
    if (response.destroyed) return;
    if (!input.messages.some((message) => message.role === "tool")) {
      send({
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
      });
    } else send({ content: "child-e2e-evidence" });
  } else if (
    input.messages.some(
      (message) =>
        typeof message.content === "string" &&
        message.content.includes("[Subagent report:"),
    )
  ) {
    send({ content: "parent-e2e-complete" });
  } else if (input.messages.some((message) => message.role === "tool")) {
    send({ content: "Waiting for child report." });
  } else {
    send({
      tool_calls: [
        {
          index: 0,
          id: "spawn-e2e",
          type: "function",
          function: {
            name: "subagent_spawn",
            arguments: JSON.stringify({
              agent: "news_custom",
              task: hold ? "child-hold-task" : "child-e2e-task",
            }),
          },
        },
      ],
    });
  }
  response.end("data: [DONE]\n\n");
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let application;
try {
  const launch = () =>
    electron.launch({
      args: [
        "--disable-gpu",
        "--in-process-gpu",
        "--no-sandbox",
        resolve("core/tests/desktop/bootstrap.mjs"),
      ],
      env: {
        ...process.env,
        MODERA_TEST_DATA: data,
        MODERA_PLUGINS_DIR: bundledPluginPath(""),
        MODERA_TRUSTED_CORE_PLUGINS_DIR: bundledPluginPath(""),
        MODERA_DEFAULT_CONFIG: resolve("core/config/default.yml"),
        ELECTRON_RENDERER_URL: "",
      },
    });
  application = await launch();
  application
    .process()
    .stderr.on("data", (chunk) => process.stderr.write(chunk));
  console.log("Subagents fixture: Electron attached");
  const page = await application.firstWindow({ timeout: 15000 });
  console.log("Subagents fixture: window ready");
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForFunction(() => !!window.modera);
  const profile = await page.evaluate(
    (baseUrl) =>
      window.modera.models.saveProfile({
        name: "Subagent fixture",
        protocol: "openai-chat",
        baseUrl,
        defaultModel: "test",
        models: ["test"],
        apiKey: "test-only",
      }),
    `http://127.0.0.1:${server.address().port}/v1`,
  );
  assert.ok(profile.id);
  await page.reload();
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable();
  const plugins = await page.evaluate(async () => {
    const projects = await window.modera.projects.list();
    return window.modera.plugins.list(projects.activeId);
  });
  const subagents = plugins.plugins.find(
    (plugin) => plugin.manifest.id === "modera.subagents",
  );
  assert.equal(
    subagents?.state,
    "active",
    JSON.stringify({
      state: subagents?.state,
      error: subagents?.error,
      issues: subagents?.issues,
    }),
  );
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "子智能体配置", exact: true })
    .click();
  const guest = async (code) =>
    application.evaluate(async ({ webContents }, code) => {
      const wc = webContents
        .getAllWebContents()
        .find((wc) => wc.getURL().includes("settings.html"));
      if (!wc) return null;
      return wc.executeJavaScript(code);
    }, code);
  await expect
    .poll(() => guest("document.querySelector('#roles').innerText"))
    .toContain("探索智能体");
  await expect
    .poll(() =>
      guest(
        "[...document.querySelector('[name=profileId]').options].map(option => option.textContent).join(',')",
      ),
    )
    .toContain("Subagent fixture");
  await guest(
    "(() => { const description=document.querySelector('#editor').elements.namedItem('description'); description.value='未保存的草稿'; description.dispatchEvent(new Event('input',{bubbles:true})); [...document.querySelectorAll('#roles button')].find(button => button.querySelector('.role-name')?.textContent === '审查智能体').click(); [...document.querySelectorAll('#roles button')].find(button => button.querySelector('.role-name')?.textContent === '探索智能体').click(); })()",
  );
  await expect
    .poll(() =>
      guest(
        "document.querySelector('#editor').elements.namedItem('description').value",
      ),
    )
    .toBe("未保存的草稿");
  await guest("document.querySelector('#discard').click()");
  await expect
    .poll(() =>
      guest(
        "document.querySelector('#editor').elements.namedItem('description').value",
      ),
    )
    .toBe("只读探索与资料查证");
  await guest("document.querySelector('#add').click()");
  await guest(
    `(() => { const f = document.querySelector('#editor'); for (const [key,value] of Object.entries({id:'news_custom',name:'新闻智能体',description:'搜索新闻并核实来源',prompt:'Gather evidence using available read tools',maxSteps:'15',duration:'120',maxTokens:'10000'})) f.elements.namedItem(key).value=value; f.elements.namedItem('customModel').checked=true; f.elements.namedItem('profileId').value=${JSON.stringify(profile.id)}; f.elements.namedItem('model').value='test'; f.elements.namedItem('policy').value='custom'; f.elements.namedItem('tools').value='filesystem_read'; f.dispatchEvent(new Event('change',{bubbles:true})); f.requestSubmit(); })()`,
  );
  await expect
    .poll(() => guest("document.querySelector('#message').innerText"))
    .toContain("已保存");
  await expect
    .poll(() => guest("document.querySelector('#role-summary').innerText"))
    .toContain("指定 1 个工具");
  await guest(
    "document.querySelector('#editor').elements.namedItem('enabled').checked=false; document.querySelector('#editor').requestSubmit()",
  );
  await expect
    .poll(() => guest("document.querySelector('#roles').innerText"))
    .toContain("已停用");
  await guest(
    "document.querySelector('#editor').elements.namedItem('enabled').checked=true; document.querySelector('#editor').requestSubmit()",
  );
  await expect
    .poll(() => guest("document.querySelector('#roles').innerText"))
    .not.toContain("已停用");
  const png = await application.evaluate(async ({ webContents }) => {
    const wc = webContents
      .getAllWebContents()
      .find((wc) => wc.getURL().includes("settings.html"));
    return (await wc.capturePage()).toPNG().toString("base64");
  });
  await writeFile(join(artifacts, "settings.png"), Buffer.from(png, "base64"));
  await page.getByRole("button", { name: "主页", exact: true }).click();
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("父会话独有信息：请让子智能体 调查任务。");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const approval = page.locator(".mu-agent-tool-approval");
  await expect(approval).toBeVisible();
  await approval.getByRole("button", { name: "允许", exact: true }).click();
  const openDisclosure = async (locator) => {
    await expect(locator).toHaveCount(1);
    if ((await locator.getAttribute("aria-expanded")) === "false")
      await locator.click();
  };
  await openDisclosure(
    page.locator(
      ".workspace .delegation-tool-card:visible .mu-tool-execution-summary",
    ),
  );
  await expect(page.locator(".workspace .delegation-tool-row")).toContainText(
    "等待授权",
  );
  await page.waitForFunction(async () =>
    (await window.modera.approvals.list()).some(
      (item) => item.call.name === "filesystem_read",
    ),
  );
  await expect(page.locator(".workspace .delegation-card-body")).toContainText(
    "主智能体正在等待子智能体结果",
  );
  await page.locator(".workspace .delegation-open").click();
  const childApproval = page.locator(
    ".child-conversation-panel:visible .mu-agent-tool-approval",
  );
  await expect(childApproval).toBeVisible();
  await childApproval
    .getByRole("button", { name: "允许", exact: true })
    .click();
  await expect(page.locator(".child-conversations")).toHaveCount(0);
  await expect(page.locator(".workspace")).toContainText(
    "parent-e2e-complete",
    { timeout: 15000 },
  );
  const persisted = await page.evaluate(async () => {
    const projects = await window.modera.projects.list();
    const list = (await window.modera.conversations.list(projects.activeId))
      .value;
    const child = list.find((item) => item.delegationSource);
    return {
      child: (await window.modera.conversations.get(child.id)).value,
      parent: (
        await window.modera.conversations.get(
          child.delegationSource.parentSessionId,
        )
      ).value,
    };
  });
  assert.equal(persisted.child.run.status, "completed");
  assert.equal(
    persisted.parent.messages.filter((message) => message.delegationReport)
      .length,
    1,
  );
  assert.equal(
    persisted.child.messages.some((message) =>
      message.content.includes("父会话独有信息"),
    ),
    false,
  );
  await expect(
    page.getByRole("navigation", { name: "对话列表" }),
  ).not.toContainText("探索智能体");
  await openDisclosure(page.locator(".workspace .mu-agent-activity-toggle"));
  await openDisclosure(
    page.locator(
      ".workspace .delegation-tool-card:visible .mu-tool-execution-summary",
    ),
  );
  await expect(
    page.locator(
      ".workspace .delegation-tool-card:visible .delegation-section",
    ),
  ).toContainText(["提示词", "工具活动", "摘要"]);
  await page
    .locator(".workspace .delegation-tool-card:visible .delegation-open")
    .click();
  await expect(page.locator(".child-conversation-panel:visible")).toContainText(
    "child-e2e-evidence",
  );
  await expect(page.locator(".workspace")).toContainText("parent-e2e-complete");
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable();
  await page.screenshot({ path: join(artifacts, "child-conversation.png") });
  await page.reload();
  await page
    .getByRole("button", { name: persisted.parent.title, exact: true })
    .click();
  await openDisclosure(page.locator(".workspace .mu-agent-activity-toggle"));
  await openDisclosure(
    page.locator(
      ".workspace .delegation-tool-card:visible .mu-tool-execution-summary",
    ),
  );
  await expect(
    page.locator(
      ".workspace .delegation-tool-card:visible .delegation-section",
    ),
  ).toContainText(["提示词", "工具活动", "摘要"]);
  await page
    .locator(".workspace .delegation-tool-card:visible .delegation-open")
    .click();
  await expect(page.locator(".child-conversation-panel:visible")).toContainText(
    "child-e2e-evidence",
  );
  await page.screenshot({ path: join(artifacts, "parent-conversation.png") });
  hold = true;
  await page.getByRole("button", { name: "新对话", exact: true }).click();
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("启动子智能体，然后停止子任务。");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(approval).toBeVisible();
  await approval.getByRole("button", { name: "允许", exact: true }).click();
  await expect(
    page.locator(".workspace .delegation-tool-card:visible"),
  ).toHaveCount(1);
  await openDisclosure(
    page.locator(
      ".workspace .delegation-tool-card:visible .mu-tool-execution-summary",
    ),
  );
  await expect(
    page.locator(
      ".workspace .delegation-tool-card:visible .delegation-identity",
    ),
  ).toContainText("运行中");
  await page
    .locator(".workspace .delegation-tool-card:visible .delegation-open")
    .click();
  await expect(page.locator(".child-conversation-panel:visible")).toContainText(
    "运行中",
  );
  await page.getByRole("button", { name: "停止子智能体", exact: true }).click();
  await expect(page.locator(".child-conversation-panel:visible")).toContainText(
    "已停止",
  );
  await expect(page.locator(".workspace")).toContainText("parent-e2e-complete");
  await expect(page.locator(".child-conversations")).toHaveCount(0);
  await application.close();
  application = await launch();
  const restarted = await application.firstWindow({ timeout: 15000 });
  restarted.on("pageerror", (error) => errors.push(error.message));
  await restarted.waitForFunction(() => !!window.modera);
  await restarted.getByRole("button", { name: "设置", exact: true }).click();
  await restarted
    .locator(".settings-nav")
    .getByRole("button", { name: "子智能体配置", exact: true })
    .click();
  await expect
    .poll(() => guest("document.querySelector('#roles').innerText"))
    .toContain("新闻智能体");
  await guest(
    "[...document.querySelectorAll('#roles button')].find(button => button.querySelector('.role-name')?.textContent === '新闻智能体').click()",
  );
  const recoveredConfig = await guest(
    "(() => { const f=document.querySelector('#editor');return {enabled:f.elements.namedItem('enabled').checked,profileId:f.elements.namedItem('profileId').value,model:f.elements.namedItem('model').value,tools:f.elements.namedItem('tools').value,maxSteps:f.elements.namedItem('maxSteps').value,duration:f.elements.namedItem('duration').value} })()",
  );
  assert.deepEqual(recoveredConfig, {
    enabled: true,
    profileId: profile.id,
    model: "test",
    tools: "filesystem_read",
    maxSteps: "15",
    duration: "120",
  });
  await guest(
    "document.querySelector('#template').value='explorer'; document.querySelector('#template').dispatchEvent(new Event('change')); document.querySelector('#editor').requestSubmit()",
  );
  await expect
    .poll(() => guest("document.querySelector('#roles').innerText"))
    .toContain("探索智能体（自定义）");
  await guest(
    "document.querySelector('#remove').click(); document.querySelector('#remove').click()",
  );
  await expect
    .poll(() => guest("document.querySelector('#roles').innerText"))
    .not.toContain("探索智能体（自定义）");
  assert.deepEqual(errors, []);
  assert.ok(
    requests.some((input) =>
      input.messages.some((message) => message.content === "child-e2e-task"),
    ),
  );
  console.log(
    "Subagents desktop passed: real plugin activation, spawn approval, report join, child navigation/transcript, settings CRUD/templates, model/tool limits, full restart persistence, reload persistence and child stop.",
  );
} finally {
  if (application) {
    const process = application.process();
    const timer = setTimeout(() => process.kill(), 10000);
    try {
      await application.close();
    } finally {
      clearTimeout(timer);
    }
  }
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  await rm(data, { recursive: true, force: true });
}
