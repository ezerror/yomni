import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { localAuthFixture } from "./local-auth-fixture.mjs";
import {
  prepareAccount,
  workbenchPage,
  nativeServiceCall,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const desktop = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const artifacts = join(desktop, "artifacts/desktop", `inbox-${Date.now()}`);
const profile = join(artifacts, "profile");
const workspace = join(artifacts, "workspace");
await mkdir(workspace, { recursive: true });
await mkdir(profile, { recursive: true });
await writeFile(
  join(workspace, "report.txt"),
  "Inbox local acceptance fixture.\n",
);
const auth = await localAuthFixture();
const config = parse(
  await readFile(join(desktop, "config/default.yml"), "utf8"),
);
config.profiles.default.plugins["yomni.user-accounts"].config = auth.config;
config.profiles.default.plugins["yomni.memory"].enabled = false;
await writeFile(join(artifacts, "fixture.yml"), stringify(config));
const plugins = process.env.YOMNI_TEST_SOURCE_PLUGINS
  ? resolve(process.env.YOMNI_TEST_SOURCE_PLUGINS)
  : await prepareBundledPlugins();
const result = {
  artifacts,
  plugins,
  checks: [],
  pageErrors: [],
  requests: [],
  passed: false,
};
const server = createServer(async (request, response) => {
  try {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    if (!raw)
      return response.end(JSON.stringify({ data: [{ id: "inbox-fixture" }] }));
    const input = JSON.parse(raw);
    const user = input.messages?.findLast((item) => item.role === "user");
    const content =
      typeof user?.content === "string"
        ? user.content
        : JSON.stringify(user?.content);
    const kind = /INBOX_CASE:(\w+)/.exec(content)?.[1] ?? "result";
    const answered = input.messages?.some((item) => item.role === "tool");
    const tool = kind === "question" ? "ask_user_question" : "filesystem_read";
    const advertised = input.tools?.map((item) => item.function?.name) ?? [];
    result.requests.push({ kind, answered, tools: advertised });
    const args =
      kind === "question"
        ? {
            questions: [
              {
                id: "format",
                title: "Choose the report format",
                options: [
                  { id: "md", title: "Markdown" },
                  { id: "html", title: "HTML" },
                ],
                skippable: false,
              },
              {
                id: "notes",
                title: "Notes for the report",
                options: [],
                freeText: true,
                skippable: false,
              },
            ],
          }
        : { path: "." };
    const delta =
      !answered && kind !== "result"
        ? {
            tool_calls: [
              {
                index: 0,
                id: `inbox-${kind}`,
                type: "function",
                function: { name: tool, arguments: JSON.stringify(args) },
              },
            ],
          }
        : { content: `Inbox ${kind} finished. The report is ready.` };
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`,
    );
    response.end(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: delta.tool_calls ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`,
    );
  } catch (error) {
    response.writeHead(500);
    response.end(String(error));
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const env = {
  ...process.env,
  YOMNI_TEST_DATA: profile,
  YOMNI_DATA_DIR: profile,
  YOMNI_DEFAULT_CONFIG: join(artifacts, "fixture.yml"),
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_DEV_BRIDGE_DIR",
  "YOMNI_CONFIG",
  "PAL_CONFIG",
  "PAL_DATA_DIR",
])
  delete env[key];
let app, page;
const logs = [];
const capture = async (name) => {
  await page.waitForTimeout(400);
  await page.screenshot({
    path: join(artifacts, `${name}.png`),
    animations: "disabled",
  });
};
try {
  app = await electron.launch({
    args: [join(desktop, "tests/desktop/bootstrap.mjs")],
    cwd: desktop,
    env,
    timeout: 60000,
  });
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on("data", (chunk) => logs.push(String(chunk)));
  page = await workbenchPage(app);
  page.on("pageerror", (error) => result.pageErrors.push(error.message));
  page.setDefaultTimeout(20000);
  await prepareAccount(page, auth.credentials);
  await page.locator(".composer textarea").waitFor({ state: "visible" });
  await resizeNativeWorkbench(app, page, 1280, 900);
  await page.evaluate(async () => {
    const slot = "yomni.app-shell.workspace";
    const root = (request) =>
      globalThis.yomniPlatform.ui.slotCall({ slot, locale: "en", request });
    const mounted = await root({ operation: "mount", slot, context: {} });
    const contribution = mounted.snapshot.contributions.find(
      (item) => item.owner === "yomni.app-conversations",
    );
    if (!contribution) throw new Error("Conversation workspace unavailable");
    globalThis.__inboxAcceptance = {
      root,
      mount: mounted.id,
      call: (alias, method, input = {}, scope = {}) =>
        root({
          operation: "service",
          mount: mounted.id,
          handle: contribution.handle,
          request: { operation: "call", alias, method, input, scope },
        }),
    };
  });
  const call = (alias, method, input = {}, scope = {}) =>
    page.evaluate(
      ({ alias, method, input, scope }) =>
        globalThis.__inboxAcceptance.call(alias, method, input, scope),
      { alias, method, input, scope },
    );
  await call("projectOperations", "importDirectory", {
    path: workspace,
    displayName: "Inbox acceptance",
  });
  const projects = (await call("projects", "snapshot")).snapshot;
  const project = projects.items.find((item) => item.id === projects.activeId);
  const model = await call("modelOperations", "save", {
    name: "Inbox local fixture",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: "local-fixture-only",
    defaultModel: "inbox-fixture",
    models: ["inbox-fixture"],
    enabled: true,
  });
  const selection = {
    profileId: model.id,
    model: "inbox-fixture",
    reasoningEffort: "none",
  };
  await call("modelOperations", "setDefault", { selection });
  await call("toolsManagement", "setLoadingMode", {
    tools: ["ask_user_question", "filesystem_read"],
    mode: "resident",
  });
  await call("toolsManagement", "setApprovalMode", { mode: "ask" });
  await page
    .locator('[data-workbench-id="yomni.notifications.inbox"]')
    .first()
    .click();
  await expect(page.locator(".inbox-workbench")).toBeVisible();
  await capture("empty-light");
  result.checks.push("Inbox opens through its declared workbench contribution");
  const runs = [];
  for (const kind of ["question", "approval", "result"]) {
    const conversation = await call(
      "workflowWrite",
      "create",
      { args: [project.id] },
      { projectId: project.id },
    );
    const run = await call(
      "runsCommands",
      "start",
      {
        args: [
          {
            projectId: project.id,
            sessionId: conversation.id,
            content: `INBOX_CASE:${kind}`,
            selection,
          },
        ],
      },
      { projectId: project.id, sessionId: conversation.id },
    );
    runs.push({ kind, sessionId: conversation.id, ...run });
  }
  result.runs = runs;
  await expect(page.locator(".yomni-inbox-item")).toHaveCount(3);
  await capture("inbox-light");
  await writeFile(
    join(artifacts, "ready.json"),
    JSON.stringify({ artifacts, projectId: project.id, runs }, null, 2),
  );
  console.log(`INBOX_READY ${artifacts}`);
  if (process.env.YOMNI_INBOX_INTERACTIVE === "1") {
    for (;;) {
      try {
        await readFile(join(artifacts, "finish.json"));
        break;
      } catch {}
      await new Promise((done) => setTimeout(done, 500));
    }
  } else {
    const inbox = page.locator(".inbox-workbench");
    const snapshot = () => call("notificationsQuery", "snapshot");
    // Reading is independent from answering or approving.
    await inbox.getByRole("button", { name: /全部已读|Mark all read/ }).click();
    await expect(page.locator(".yomni-inbox-item")).toHaveCount(2);
    await expect
      .poll(
        async () =>
          (await snapshot()).items.filter((item) => item.pending).length,
      )
      .toBe(2);
    result.checks.push(
      "Mark all read preserves both live requests and moves only the result to history",
    );
    await inbox.getByRole("tab", { name: /历史|History/ }).click();
    await expect(page.locator(".yomni-inbox-item")).toHaveCount(1);
    await page.locator(".yomni-inbox-item").click();
    await expect(page.locator(".yomni-inbox-detail")).toContainText(
      "The report is ready",
    );
    await capture("result-history-light");
    await inbox.getByRole("tab", { name: /待关注|Needs attention/ }).click();
    const question = page
      .locator(".yomni-inbox-item")
      .filter({ hasText: "Choose the report format" });
    await question.click();
    await capture("question-light");
    await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
    await capture("question-dark");
    await resizeNativeWorkbench(app, page, 800, 760);
    await capture("question-narrow-dark");
    await expect(page.locator(".yomni-collection-detail-list")).toBeHidden();
    await inbox.getByRole("button", { name: /返回|Back/, exact: true }).click();
    await expect(question).toBeVisible();
    await question.click();
    await inbox.getByRole("radio", { name: "Markdown", exact: true }).click();
    await page
      .locator(".inbox-workbench textarea")
      .fill("Keep the report concise.");
    await page.locator(".inbox-workbench textarea").press("Control+Enter");
    await expect(question).toHaveCount(0);
    await expect
      .poll(
        async () =>
          (await snapshot()).items.find((item) => item.kind === "question")
            ?.pending,
      )
      .toBe(false);
    result.checks.push("Batched question answers resume the real run");
    await resizeNativeWorkbench(app, page, 1280, 900);
    const approval = page
      .locator(".yomni-inbox-item")
      .filter({ hasText: /读取文件或目录|Read file/ });
    await approval.click();
    await capture("approval-dark");
    await inbox.getByRole("button", { name: /允许一次|Approve once/ }).click();
    await expect
      .poll(
        async () =>
          (await snapshot()).items.find((item) => item.kind === "approval")
            ?.pending,
      )
      .toBe(false);
    result.checks.push("Approve once resumes the original scoped tool call");
    // A new approval can also be resolved from the original source, without an Inbox click.
    const conversation = await call(
      "workflowWrite",
      "create",
      { args: [project.id] },
      { projectId: project.id },
    );
    await call(
      "runsCommands",
      "start",
      {
        args: [
          {
            projectId: project.id,
            sessionId: conversation.id,
            content: "INBOX_CASE:approval",
            selection,
          },
        ],
      },
      { projectId: project.id, sessionId: conversation.id },
    );
    await expect
      .poll(
        async () =>
          (await snapshot()).items.filter(
            (item) => item.pending && item.kind === "approval",
          ).length,
      )
      .toBe(1);
    const approvals = await call("toolsCatalog", "approvals");
    const pending = approvals.pending.find(
      (item) => item.sessionId === conversation.id,
    );
    assert.ok(pending, "Original tool source exposes the same approval");
    await call(
      "toolsManagement",
      "resolveApproval",
      { id: pending.id, allow: false },
      { projectId: project.id, sessionId: conversation.id },
    );
    await expect
      .poll(
        async () =>
          (await snapshot()).items.filter((item) => item.pending).length,
      )
      .toBe(0);
    result.checks.push(
      "Resolving the source request outside Inbox updates its history immediately",
    );
    await inbox.getByRole("tab", { name: /历史|History/ }).click();
    await page.locator(".yomni-inbox-item").first().focus();
    await page.keyboard.press("End");
    await expect(
      page.locator('.yomni-inbox-item[aria-current="true"]'),
    ).toHaveCount(1);
    await page.keyboard.press("ArrowUp");
    const historyRows = page.locator(".yomni-inbox-item");
    await expect(
      historyRows.nth((await historyRows.count()) - 2),
    ).toHaveAttribute("aria-current", "true");
    const search = inbox.getByRole("textbox", {
      name: /搜索收件箱|Search inbox/,
    });
    await search.fill("no-such-inbox-item");
    await expect(inbox).toContainText(/没有匹配的事项|No matching items/);
    await inbox.getByRole("button", { name: /清除筛选|Clear filters/ }).click();
    await inbox.getByRole("combobox").last().click();
    await capture("source-menu-dark");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    result.checks.push(
      "Narrow detail/back navigation, keyboard list selection, search and source popup work",
    );
    await nativeServiceCall(page, "appearance", "setMode", { mode: "light" });
    await capture("history-light");
    const before = (await snapshot()).items
      .filter((item) => !item.pending && (item.read || item.resolvedAt))
      .map((item) => item.id);
    await page.reload();
    await page
      .locator('[data-workbench-id="yomni.notifications.inbox"]')
      .first()
      .click();
    await page
      .locator(".inbox-workbench")
      .getByRole("tab", { name: /历史|History/ })
      .click();
    await expect(page.locator(".yomni-inbox-item")).toHaveCount(before.length);
    await capture("history-after-reload");
    result.checks.push("Resolved history survives renderer reload");
    await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
    await page.reload();
    await page
      .locator('[data-workbench-id="yomni.notifications.inbox"]')
      .first()
      .click();
    await page
      .locator(".inbox-workbench")
      .getByRole("tab", { name: "History", exact: true })
      .click();
    await page.locator(".yomni-inbox-item").first().click();
    await capture("history-english");
    await page
      .locator(".inbox-workbench")
      .getByRole("button", { name: "Open conversation", exact: true })
      .click();
    await expect(page.locator(".composer textarea")).toBeVisible();
    result.checks.push(
      "English labels render and Open conversation returns to the original chat",
    );
  }
  result.passed = result.pageErrors.length === 0;
} catch (error) {
  result.failure = error.stack;
  if (page && !page.isClosed()) await capture("failure").catch(() => {});
  console.error(error);
  await writeFile(join(artifacts, "host.log"), logs.join(""));
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  if (process.env.YOMNI_INBOX_INTERACTIVE === "1" && page && !page.isClosed()) {
    console.log(`INBOX_INSPECT ${artifacts}`);
    for (;;) {
      try {
        await readFile(join(artifacts, "finish.json"));
        break;
      } catch {}
      await new Promise((done) => setTimeout(done, 500));
    }
  }
} finally {
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  await writeFile(join(artifacts, "host.log"), logs.join(""));
  if (page && !page.isClosed()) {
    await page
      .evaluate(async () => {
        const state = globalThis.__inboxAcceptance;
        if (state)
          await state.root({ operation: "dispose", mount: state.mount });
      })
      .catch(() => {});
    await app
      .evaluate(({ webContents }) => {
        for (const contents of webContents.getAllWebContents())
          contents.session.flushStorageData();
      })
      .catch(() => {});
    await page.goto("about:blank").catch(() => {});
    await new Promise((done) => setTimeout(done, 500));
  }
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {});
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  await auth.close();
}
console.log(JSON.stringify(result, null, 2));
if (!result.passed) process.exitCode = 1;
