import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron } from "@playwright/test";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { accountPage, setupAdministrator } from "./account-pages.mjs";
import { enableDefaultAgent } from "./agent-runtime.mjs";

const source =
  process.env.YOMNI_WORKTREES_SOURCE;
const archive =
  process.env.YOMNI_WORKTREES_PACKAGE;
const bundledOnly =
  (process.env.YOMNI_WORKTREES_BUNDLED) ===
  "1";
if (!source && !archive && !bundledOnly)
  throw new Error(
    "Set YOMNI_WORKTREES_SOURCE, YOMNI_WORKTREES_PACKAGE or YOMNI_WORKTREES_BUNDLED=1",
  );
const exec = promisify(execFile);
const requests = [];
const server = createServer(async (request, response) => {
  if (request.url?.endsWith("models")) {
    response.end(JSON.stringify({ data: [{ id: "test" }] }));
    return;
  }
  let body = "";
  for await (const chunk of request) body += chunk;
  requests.push(JSON.parse(body));
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.end(
    `data: ${JSON.stringify({ choices: [{ delta: { content: "READY" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const data = await mkdtemp(join(tmpdir(), "yomni-worktrees-host-"));
await mkdir(resolve("artifacts"), { recursive: true });
const project = join(data, "project");
const plugins = join(data, "plugins");
const overlay = join(data, "agent.yml");
await writeFile(
  overlay,
  "version: 1\nprofiles:\n  default:\n    services:\n      host:\n        agent: { provider: yomni.default-agent, service: yomni.default-agent.runtime }\n",
);
await mkdir(project);
await mkdir(plugins);
await exec("git", ["-C", project, "init", "-b", "main"]);
await exec("git", ["-C", project, "config", "user.name", "Fixture"]);
await exec("git", [
  "-C",
  project,
  "config",
  "user.email",
  "fixture@example.invalid",
]);
await writeFile(join(project, "seed.txt"), "seed\n");
await exec("git", ["-C", project, "add", "."]);
await exec("git", ["-C", project, "commit", "-m", "seed"]);
await exec("git", ["-C", project, "branch", "feature/slash"]);
await exec("git", [
  "-C",
  project,
  "update-ref",
  "refs/remotes/origin/main",
  "HEAD",
]);
const bundled = bundledPluginPath("");
for (const item of await readdir(bundled, { withFileTypes: true })) {
  if (item.isDirectory() || item.isSymbolicLink())
    await symlink(
      join(bundled, item.name),
      join(plugins, item.name),
      "junction",
    );
}
if (source)
  await symlink(resolve(source), join(plugins, "worktrees"), "junction");

let app;
try {
  app = await electron.launch({
    args: [
      "--disable-gpu",
      "--no-sandbox",
      resolve("tests/desktop/bootstrap.mjs"),
    ],
    env: {
      ...process.env,
      YOMNI_TEST_DATA: data,
      YOMNI_PLUGINS_DIR: plugins,
      YOMNI_TRUSTED_CORE_PLUGINS_DIR: bundled,
      YOMNI_DEFAULT_CONFIG: resolve("config/default.yml"),
      YOMNI_CONFIG: overlay,
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await setupAdministrator(app, await accountPage(app), {
    username: "fixture",
    password: "fixture-password-123",
  });
  page.setDefaultTimeout(30000);
  page.on("console", (message) => {
    if (message.type() === "error") console.error("renderer:", message.text());
  });
  page.on("pageerror", (error) => console.error("page:", error.message));
  await page.waitForFunction(() => !!window.yomni);
  await enableDefaultAgent(app, page);
  if (archive) {
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [path],
      });
    }, resolve(archive));
    const installation = await page.evaluate(async () => {
      const planned = await window.yomni.plugins.market.importPackage();
      if (!planned.ok || !planned.value) return { planned };
      return {
        planned,
        confirmed: await window.yomni.plugins.market.confirmInstall(
          planned.value.token,
        ),
      };
    });
    assert.equal(installation.planned.ok, true, JSON.stringify(installation));
    assert.equal(installation.confirmed.ok, true, JSON.stringify(installation));
  }
  await page
    .locator(".composer textarea")
    .waitFor({ timeout: 10000 })
    .catch(async (error) => {
      console.error(
        "startup:",
        page.url(),
        await page.locator("body").innerText(),
      );
      throw error;
    });
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, project);
  const result = await page.evaluate(async () => {
    const imported = await window.yomni.projects.importDirectory();
    const projectId = (await window.yomni.projects.list()).activeId;
    const ticket = await window.yomni.plugins.prepareEnable(
      "yomni.worktrees",
      true,
    );
    const enabled = ticket.ok
      ? await window.yomni.plugins.setEnabled(
          "yomni.worktrees",
          true,
          ticket.value.token,
        )
      : ticket;
    const plugin = (await window.yomni.plugins.list(projectId)).plugins.find(
      (item) => item.manifest.id === "yomni.worktrees",
    );
    return {
      imported,
      projectId,
      ticket,
      enabled,
      plugin,
      ui: await window.yomni.plugins.uiList(projectId),
    };
  });
  assert.equal(result.ticket.ok, true, JSON.stringify(result));
  assert.equal(result.enabled.ok, true, JSON.stringify(result));
  await page.reload();
  await page.waitForFunction(() => !!window.yomni);
  await page
    .locator(".composer-project-bar")
    .getByRole("button", { name: "配置本地环境" })
    .click();
  await page.getByText("新建工作树", { exact: true }).waitFor();
  await page.waitForTimeout(400);
  const triggerBounds = await page
    .locator(".composer-project-bar")
    .getByRole("button", { name: "配置本地环境" })
    .boundingBox();
  const menuBounds = await page
    .locator(".composer-environment-popover")
    .boundingBox();
  assert.ok(triggerBounds && menuBounds);
  assert.ok(
    Math.abs(
      menuBounds.x + menuBounds.width - triggerBounds.x - triggerBounds.width,
    ) < 4,
  );
  assert.ok(
    Math.abs(triggerBounds.y - menuBounds.y - menuBounds.height - 6) < 4,
  );
  assert.equal(await page.getByText("环境 · 无环境").count(), 0);
  await page
    .locator(".composer-environment")
    .getByText("分支", { exact: true })
    .click();
  const branchPicker = page.locator(
    ".composer-environment .plugin-choice-list",
  );
  await branchPicker.getByPlaceholder("搜索分支...").fill("origin");
  assert.equal(
    await branchPicker
      .getByRole("button", { name: "main", exact: true })
      .count(),
    0,
  );
  assert.equal(
    await branchPicker.getByRole("button", { name: "origin/main" }).count(),
    1,
  );
  await branchPicker.getByPlaceholder("搜索分支...").fill("");
  assert.equal(await branchPicker.getByText("本地分支").count(), 1);
  assert.equal(
    await branchPicker
      .locator(".plugin-choice-group")
      .filter({ hasText: "本地分支" })
      .getByRole("button", { name: "feature/slash" })
      .count(),
    1,
  );
  await page.screenshot({
    path: resolve("artifacts/worktrees-branch-picker.png"),
  });
  await page.evaluate(() =>
    document.querySelector(".yomni-scope")?.setAttribute("data-theme", "dark"),
  );
  await page.screenshot({
    path: resolve("artifacts/worktrees-branch-picker-dark.png"),
  });
  await page.evaluate(() =>
    document.querySelector(".yomni-scope")?.setAttribute("data-theme", "light"),
  );
  await branchPicker.getByRole("button", { name: "main", exact: true }).click();
  await page.locator(".composer-environment").getByRole("switch").click();
  await page.waitForFunction(
    () =>
      document
        .querySelector('.composer-environment [role="switch"]')
        ?.getAttribute("aria-checked") === "true",
  );
  await page.waitForFunction(
    () =>
      !document
        .querySelector('.composer-environment [role="switch"]')
        ?.hasAttribute("disabled"),
  );
  const switchStyle = await page
    .locator(".composer-environment .yomni-switch")
    .evaluate((element) => {
      const style = getComputedStyle(element);
      const thumb = element.querySelector(".yomni-switch-thumb");
      return {
        width: element.getBoundingClientRect().width,
        height: element.getBoundingClientRect().height,
        radius: style.borderRadius,
        thumbRadius: thumb ? getComputedStyle(thumb).borderRadius : "",
      };
    });
  assert.equal(switchStyle.width, 36);
  assert.equal(switchStyle.height, 20);
  assert.equal(switchStyle.radius, "999px");
  assert.equal(switchStyle.thumbRadius, "50%");
  await page.screenshot({
    path: resolve("artifacts/worktrees-environment.png"),
  });
  await page.evaluate(() =>
    document.querySelector(".yomni-scope")?.setAttribute("data-theme", "dark"),
  );
  await page.screenshot({
    path: resolve("artifacts/worktrees-environment-dark.png"),
  });
  await page.evaluate(() =>
    document.querySelector(".yomni-scope")?.setAttribute("data-theme", "light"),
  );
  await page
    .locator(".composer-project-bar")
    .getByRole("button", { name: "配置本地环境" })
    .click();
  console.log(
    "admission:",
    JSON.stringify({
      state: result.plugin?.state,
      error: result.plugin?.error,
      ui: result.ui.map((item) => item.id),
    }),
  );
  const created = await page.evaluate(async (projectId) => {
    const session = (await window.yomni.conversations.create(projectId)).value;
    const request = {
      id: "yomni.worktrees.panel",
      projectId,
      sessionId: session.id,
      locale: "zh-CN",
    };
    const first = await window.yomni.plugins.uiRequest(request);
    const action = await window.yomni.plugins.uiRequest({
      ...request,
      action: {
        id: "create",
        value: JSON.stringify({
          name: "Desktop integration",
          ref: "HEAD",
          mode: "full",
        }),
      },
    });
    return { session, first, action };
  }, result.projectId);
  assert.ok(created.first);
  let entry, job;
  for (let attempt = 0; attempt < 40; attempt++) {
    const view = await page.evaluate(
      async ({ projectId, sessionId }) =>
        window.yomni.plugins.uiRequest({
          id: "yomni.worktrees.panel",
          projectId,
          sessionId,
          locale: "zh-CN",
        }),
      { projectId: result.projectId, sessionId: created.session.id },
    );
    const data = view.value?.data ?? view.data;
    entry = data?.entries?.find((item) => item.name === "Desktop integration");
    job = data?.job;
    if (entry?.resourceId && entry.state === "ready") break;
    await new Promise((done) => setTimeout(done, 500));
  }
  assert.ok(entry?.resourceId, JSON.stringify({ entry, job }));
  const bound = await page.evaluate(
    async ({ projectId, sessionId, id }) => {
      await window.yomni.plugins.uiRequest({
        id: "yomni.worktrees.panel",
        projectId,
        sessionId,
        locale: "zh-CN",
        action: { id: "bind", value: JSON.stringify({ id }) },
      });
      return window.yomni.conversations.workspace(projectId, sessionId);
    },
    {
      projectId: result.projectId,
      sessionId: created.session.id,
      id: entry.id,
    },
  );
  assert.equal(
    bound.value?.resourceId,
    entry.resourceId,
    JSON.stringify(bound),
  );
  assert.equal(bound.value?.source, "resource", JSON.stringify(bound));
  const next = await page.evaluate(
    async ({ projectId, sessionId, id }) => {
      const request = {
        id: "yomni.worktrees.panel",
        projectId,
        sessionId,
        locale: "zh-CN",
      };
      const created = await window.yomni.plugins.uiRequest({
        ...request,
        action: { id: "new-conversation", value: JSON.stringify({ id }) },
      });
      const newId = (created.value?.data ?? created.data)?.openSessionId;
      const later = await window.yomni.plugins.uiRequest(request);
      const workspace = await window.yomni.conversations.workspace(
        projectId,
        newId,
      );
      await window.yomni.plugins.uiRequest({
        ...request,
        action: { id: "unbind", value: "{}" },
      });
      const original = await window.yomni.conversations.workspace(
        projectId,
        sessionId,
      );
      return {
        newId,
        repeated: (later.value?.data ?? later.data)?.openSessionId,
        workspace,
        original,
      };
    },
    {
      projectId: result.projectId,
      sessionId: created.session.id,
      id: entry.id,
    },
  );
  assert.ok(next.newId);
  assert.equal(next.repeated, undefined);
  assert.equal(next.workspace.value?.resourceId, entry.resourceId);
  assert.equal(next.original.value?.source, "project");
  const prepared = await page.evaluate(
    async ({ projectId, baseUrl }) => {
      const profile = await window.yomni.models.saveProfile({
        name: "Worktree preparation test",
        protocol: "openai-chat",
        baseUrl,
        defaultModel: "test",
        models: ["test"],
        apiKey: "fixture",
      });
      const session = (await window.yomni.conversations.create(projectId)).value;
      const request = {
        id: "yomni.worktrees.environment",
        projectId,
        sessionId: "",
        locale: "zh-CN",
      };
      const environment = await window.yomni.plugins.uiRequest(request);
      const toggled = await window.yomni.plugins.uiRequest({
        ...request,
        action: { id: "toggle", value: "true" },
      });
      const started = await window.yomni.runs.start({
        projectId,
        sessionId: session.id,
        content: "Inspect the checkout",
        executionMode: "default",
        attachmentIds: [],
        selection: {
          profileId: profile.id,
          model: "test",
          reasoningEffort: "none",
        },
      });
      return { environment, toggled, started, sessionId: session.id };
    },
    {
      projectId: result.projectId,
      baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    },
  );
  assert.equal(prepared.started.ok, true, JSON.stringify(prepared));
  assert.equal(
    prepared.toggled.children[0]?.checked,
    true,
    JSON.stringify(prepared),
  );
  let preparedConversation;
  for (let attempt = 0; attempt < 60; attempt++) {
    preparedConversation = (
      await page.evaluate(
        (id) => window.yomni.conversations.get(id),
        prepared.sessionId,
      )
    ).value;
    if (
      preparedConversation?.messages[0]?.setupActivity?.status === "done" &&
      preparedConversation?.run?.status === "completed"
    )
      break;
    await new Promise((done) => setTimeout(done, 500));
  }
  assert.equal(
    preparedConversation?.messages[0]?.setupActivity?.status,
    "done",
    JSON.stringify(preparedConversation),
  );
  assert.equal(
    preparedConversation?.run?.status,
    "completed",
    JSON.stringify(preparedConversation),
  );
  const preparedWorkspace = (
    await page.evaluate(
      ({ projectId, sessionId }) =>
        window.yomni.conversations.workspace(projectId, sessionId),
      { projectId: result.projectId, sessionId: prepared.sessionId },
    )
  ).value;
  assert.equal(preparedWorkspace?.source, "resource");
  assert.notEqual(preparedWorkspace?.path, project);
  assert.equal(requests.length, 1);
  await page.reload();
  await page.waitForFunction(() => !!window.yomni);
  await page
    .locator(".conversation-row")
    .filter({ hasText: "Inspect the checkout" })
    .first()
    .click();
  const card = page.locator(".setup-activity");
  await card.waitFor();
  assert.match(await card.innerText(), /已创建工作树/);
  await page.screenshot({ path: resolve("artifacts/worktrees-activity.png") });
  console.log(
    JSON.stringify({
      projectId: result.projectId,
      sessionId: created.session.id,
      workspace: bound.value,
    }),
  );
  const unborn = join(data, "unborn-project");
  await mkdir(unborn);
  await exec("git", ["-C", unborn, "init", "-b", "master"]);
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, unborn);
  const emptyProject = await page.evaluate(async (baseUrl) => {
    await window.yomni.projects.importDirectory();
    const projectId = (await window.yomni.projects.list()).activeId;
    const request = {
      id: "yomni.worktrees.environment",
      projectId,
      sessionId: "",
      locale: "zh-CN",
    };
    const initial = await window.yomni.plugins.uiRequest(request);
    const branches = await window.yomni.plugins.uiRequest({
      ...request,
      action: { id: "branches" },
    });
    await window.yomni.plugins.uiRequest({ ...request, action: { id: "back" } });
    await window.yomni.plugins.uiRequest({
      ...request,
      action: { id: "toggle", value: "true" },
    });
    const profile = await window.yomni.models.saveProfile({
      name: "Unborn worktree test",
      protocol: "openai-chat",
      baseUrl,
      defaultModel: "test",
      models: ["test"],
      apiKey: "fixture",
    });
    const session = (await window.yomni.conversations.create(projectId)).value;
    const started = await window.yomni.runs.start({
      projectId,
      sessionId: session.id,
      content: "Create the first file",
      executionMode: "default",
      attachmentIds: [],
      selection: {
        profileId: profile.id,
        model: "test",
        reasoningEffort: "none",
      },
    });
    return { projectId, sessionId: session.id, initial, branches, started };
  }, `http://127.0.0.1:${server.address().port}/v1`);
  assert.equal(emptyProject.initial.children[0]?.icon, "worktree");
  assert.equal(
    emptyProject.branches.children[0]?.groups[1]?.options[0]?.label,
    "master",
  );
  assert.equal(
    emptyProject.started.ok,
    true,
    JSON.stringify(emptyProject.started),
  );
  let emptyConversation;
  for (let attempt = 0; attempt < 60; attempt++) {
    emptyConversation = (
      await page.evaluate(
        (id) => window.yomni.conversations.get(id),
        emptyProject.sessionId,
      )
    ).value;
    if (
      emptyConversation?.messages[0]?.setupActivity?.status === "done" &&
      emptyConversation?.run?.status === "completed"
    )
      break;
    await new Promise((done) => setTimeout(done, 500));
  }
  assert.equal(
    emptyConversation?.messages[0]?.setupActivity?.status,
    "done",
    JSON.stringify(emptyConversation),
  );
  assert.equal(
    emptyConversation?.run?.status,
    "completed",
    JSON.stringify(emptyConversation),
  );
  const emptyWorkspace = (
    await page.evaluate(
      ({ projectId, sessionId }) =>
        window.yomni.conversations.workspace(projectId, sessionId),
      { projectId: emptyProject.projectId, sessionId: emptyProject.sessionId },
    )
  ).value;
  assert.equal(emptyWorkspace?.source, "resource");
  assert.match(
    (
      await exec("git", ["-C", emptyWorkspace.path, "branch", "--show-current"])
    ).stdout.trim(),
    /^yomni\//,
  );
  await assert.rejects(
    exec("git", ["-C", unborn, "rev-parse", "--verify", "HEAD"]),
  );
  await page.reload();
  await page.waitForFunction(() => !!window.yomni);
  await page
    .locator(".conversation-row")
    .filter({ hasText: "Create the first file" })
    .first()
    .click();
  await page.locator(".setup-activity").waitFor();
  assert.match(
    await page.locator(".setup-activity").innerText(),
    /已创建工作树/,
  );
  await page.screenshot({
    path: resolve("artifacts/worktrees-unborn-activity.png"),
  });
} finally {
  if (app) await app.close();
  await new Promise((done) => server.close(done));
}
