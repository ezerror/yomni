import { _electron as electron, expect } from "@playwright/test";
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  workbenchPage,
  prepareAccount,
  nativeContributionCall,
} from "./native-services.mjs";

// Exercise shipped plugin connections, not replacement React components or private host services.
const artifacts = resolve(
  "artifacts/desktop",
  `plugin-functional-${Date.now()}`,
);
const data = join(artifacts, "profile");
await mkdir(data, { recursive: true });
let readRequested = false;
const requests = [];
const server = createServer(async (request, response) => {
  if (request.method === "GET") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ data: [{ id: "fixture" }] }));
    return;
  }
  let raw = "";
  for await (const chunk of request) raw += chunk;
  const input = JSON.parse(raw || "{}");
  const prompt =
    input.messages?.filter((message) => message.role === "user").at(-1)
      ?.content ?? "";
  requests.push({
    prompt,
    tools: (input.tools ?? []).map((tool) => tool.function.name),
    toolResults: (input.messages ?? [])
      .filter((message) => message.role === "tool")
      .map((message) => message.content),
  });
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  const send = (delta) =>
    response.write(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: delta.tool_calls ? "tool_calls" : "stop" }] })}\n\n`,
    );
  if (String(prompt).includes("file-reference-regression") && !readRequested) {
    readRequested = true;
    const direct = requests.at(-1).tools.includes("filesystem_read");
    send({
      tool_calls: [
        {
          index: 0,
          id: "read-reference",
          type: "function",
          function: {
            name: direct ? "filesystem_read" : "yomni_tool_call",
            arguments: JSON.stringify(
              direct
                ? { path: "reference.txt" }
                : { tool: "filesystem_read", input: { path: "reference.txt" } },
            ),
          },
        },
      ],
    });
  } else
    send({
      content: String(prompt).includes("WORKFLOW")
        ? "WORKFLOW_CONNECTED_OK"
        : String(prompt).includes("file-reference-regression")
          ? "FILE_REFERENCE_OK"
          : "ASSISTANT_CHAT_OK",
    });
  response.end("data: [DONE]\n\n");
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const env = {
  ...process.env,
  YOMNI_TEST_DATA: data,
  YOMNI_DATA_DIR: data,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.YOMNI_PLUGINS_DIR;
delete env.YOMNI_TRUSTED_CORE_PLUGINS_DIR;
if (process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS) {
  env.YOMNI_PLUGINS_DIR =
    process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS;
  env.YOMNI_TRUSTED_CORE_PLUGINS_DIR =
    process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS;
  env.YOMNI_DEFAULT_CONFIG = resolve("config/default.yml");
}
let app, page;
const logs = [],
  result = { artifacts, steps: [], passed: false };
const mark = (phase) =>
  appendFileSync(
    join(artifacts, "progress.log"),
    `${new Date().toISOString()} ${phase}\n`,
  );
const call = (alias, method, input = {}) => {
  mark(`${alias}.${method}`);
  return nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
};
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env,
    timeout: 60000,
  });
  mark("launched");
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on("data", (chunk) => {
      logs.push(String(chunk));
      appendFileSync(join(artifacts, "live-host.log"), chunk);
    });
  page = await workbenchPage(app);
  await prepareAccount(page);
  mark("account-ready");
  await expect(page.locator(".composer textarea")).toBeEditable({
    timeout: 30000,
  });
  const profile = await call("modelOperations", "save", {
    name: "Regression model",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: "fixture-key",
    defaultModel: "fixture",
    models: ["fixture"],
    enabled: true,
  });
  await call("modelOperations", "setDefault", {
    selection: {
      profileId: profile.id,
      model: "fixture",
      reasoningEffort: "none",
    },
  });
  await page.getByRole("button", { name: "账户菜单", exact: true }).click();
  await page.getByRole("menuitem", { name: /^设置/ }).click();
  await expect(
    page.getByRole("region", { name: "界面与语言", exact: true }),
  ).toBeVisible();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "智能体", exact: true })
    .click();
  let agents;
  await expect
    .poll(
      async () => {
        for (const candidate of app.context().pages()) {
          if (
            candidate.isClosed() ||
            !candidate.url().startsWith("yomni-plugin-ui://")
          )
            continue;
          try {
            if (
              await candidate
                .getByRole("heading", { name: "智能体与团队", exact: true })
                .count()
            ) {
              agents = candidate;
              return true;
            }
          } catch (error) {
            if (!candidate.isClosed()) throw error;
          }
        }
        return false;
      },
      { timeout: 15000 },
    )
    .toBe(true);
  await expect(
    agents.getByRole("button", { name: "新建智能体", exact: true }),
  ).toBeEnabled();
  await expect(
    agents.getByText("无法加载智能体，请重试。", { exact: true }),
  ).toHaveCount(0);
  result.steps.push(
    "Agent settings load tool/model options with no active run",
  );
  await agents.screenshot({ path: join(artifacts, "agent-settings.png") });
  await page.getByRole("button", { name: "主页", exact: true }).click();
  await expect(page.locator(".composer textarea")).toBeEditable();
  const project = await call("projects", "get", { id: "default" });
  await writeFile(join(project.path, "reference.txt"), "FILE_REFERENCE_OK");
  await page.locator(".composer textarea").fill("file-reference-regression");
  await page.locator(".composer textarea").press("Enter");
  mark("file-chat-submitted");
  await expect
    .poll(
      async () => {
        const allow = page.getByRole("button", { name: "允许", exact: true });
        if (await allow.isVisible()) await allow.click();
        return await page.getByRole("log").innerText();
      },
      { timeout: 30000 },
    )
    .toContain("FILE_REFERENCE_OK");
  await expect(
    page.getByRole("button", { name: "发送", exact: true }),
  ).toBeVisible({ timeout: 15000 });
  const activity = page.locator(".yomni-agent-activity-toggle").first();
  if ((await activity.getAttribute("aria-expanded")) !== "true")
    await activity.click();
  await page.getByRole("button", { name: /读取文件.*reference.txt/ }).click();
  const link = page
    .getByRole("link", { name: "reference.txt", exact: true })
    .first();
  await expect(link).toBeVisible();
  // A real calling window owns consent even if another window was created later.
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().includes("/index.html"),
    );
    window?.focus();
  });
  await link.click();
  await page
    .getByRole("button", { name: "允许一次", exact: true })
    .click({ timeout: 15000 });
  await expect(
    page.getByRole("tabpanel", { name: "reference.txt", exact: true }),
  ).toBeVisible({ timeout: 15000 });
  await expect(
    page.getByRole("textbox", { name: "reference.txt", exact: true }),
  ).toBeVisible();
  expect(
    requests.some((request) =>
      request.toolResults.some((value) =>
        String(value).includes("FILE_REFERENCE_OK"),
      ),
    ),
  ).toBe(true);
  result.steps.push(
    "Completed tool file reference opens the selected file provider after ordinary consent",
  );
  await page.screenshot({ path: join(artifacts, "file-reference.png") });

  await page.getByRole("combobox", { name: "工作模式", exact: true }).click();
  await page.getByRole("option", { name: "伙伴", exact: true }).click();
  const newChat = page.getByRole("button", {
    name: "新聊天: My assistant",
    exact: true,
  });
  await newChat.click({ timeout: 15000 });
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable({ timeout: 15000 });
  await expect(
    page.getByRole("button", { name: "文件", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("ASSISTANT_CHAT_OK");
  await page.getByRole("textbox", { name: "消息", exact: true }).press("Enter");
  await expect(page.getByRole("log")).toContainText("ASSISTANT_CHAT_OK", {
    timeout: 30000,
  });
  await expect(
    page.getByRole("button", { name: "停止生成", exact: true }),
  ).toHaveCount(0);
  await newChat.click();
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable({ timeout: 15000 });
  result.steps.push(
    "Two independent assistant chats become editable and use the configured model without raw translation keys",
  );
  await page.screenshot({ path: join(artifacts, "assistant-chat.png") });
  await page.getByRole("combobox", { name: "工作模式", exact: true }).click();
  await page.getByRole("option", { name: "项目", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "文件", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "工作流", exact: true }).click();
  await page.getByRole("button", { name: "新建工作流", exact: true }).click();
  await page
    .getByLabel("工作流名称", { exact: true })
    .fill("Connected workflow");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "创建", exact: true })
    .click();
  await page
    .getByRole("button", { name: "节点操作", exact: true })
    .last()
    .click();
  await page.getByRole("menuitem", { name: "配置节点", exact: true }).click();
  await page
    .getByLabel("提示词", { exact: true })
    .fill("WORKFLOW regression: reply WORKFLOW_CONNECTED_OK");
  await page.getByRole("button", { name: "保存工作流", exact: true }).click();
  await page
    .getByRole("button", { name: "返回工作流列表", exact: true })
    .click();
  await page
    .getByRole("button", { name: "执行 Connected workflow", exact: true })
    .click();
  await expect
    .poll(
      async () => {
        const saved = JSON.parse(
          await readFile(
            join(
              data,
              "data/plugins/storage/yomni.workflow/workflow-workbench.json",
            ),
            "utf8",
          ),
        );
        return saved.flows.at(-1)?.nodes["task-1"]?.output;
      },
      { timeout: 30000 },
    )
    .toBe("WORKFLOW_CONNECTED_OK");
  result.steps.push(
    "Workflow pointer click reaches its own button and runs through the public run service",
  );
  await page.screenshot({ path: join(artifacts, "workflow-completed.png") });
  for (const mode of ["dark", "light"]) {
    await page.evaluate(
      (mode) =>
        window.yomniPlatform.services.call("appearance", "setMode", { mode }),
      mode,
    );
    await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
    await page.screenshot({ path: join(artifacts, `theme-${mode}.png`) });
  }
  result.passed = true;
} catch (error) {
  result.error = error.stack;
  if (page && !page.isClosed())
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
  throw error;
} finally {
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify({ ...result, requests }, null, 2),
  );
  await writeFile(join(artifacts, "host.log"), logs.join(""));
  if (app && app.process().exitCode === null) {
    const closed = app.waitForEvent("close", { timeout: 20000 });
    void call("application", "quit").catch(() => {});
    await closed;
  }
  await new Promise((done) => server.close(done));
  console.log(JSON.stringify(result, null, 2));
}
