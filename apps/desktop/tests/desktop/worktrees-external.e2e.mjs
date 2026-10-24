import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron } from "@playwright/test";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import { accountPage, setupAdministrator } from "./account-pages.mjs";

const source = process.env.PAL_WORKTREES_SOURCE;
if (!source)
  throw new Error(
    "Set PAL_WORKTREES_SOURCE to the built external plugin directory",
  );
const exec = promisify(execFile);
const data = await mkdtemp(join(tmpdir(), "pal-worktrees-host-"));
const project = join(data, "project");
const plugins = join(data, "plugins");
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
const bundled = bundledPluginPath("");
for (const item of await readdir(bundled, { withFileTypes: true })) {
  if (item.isDirectory())
    await symlink(
      join(bundled, item.name),
      join(plugins, item.name),
      "junction",
    );
}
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
      PAL_TEST_DATA: data,
      PAL_PLUGINS_DIR: plugins,
      PAL_TRUSTED_CORE_PLUGINS_DIR: bundled,
      PAL_DEFAULT_CONFIG: resolve("config/default.yml"),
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
  await page.waitForFunction(() => !!window.pal);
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
    const imported = await window.pal.projects.importDirectory();
    const projectId = (await window.pal.projects.list()).activeId;
    const ticket = await window.pal.plugins.prepareEnable(
      "pal.worktrees",
      null,
      true,
    );
    const enabled = ticket.ok
      ? await window.pal.plugins.setEnabled(
          "pal.worktrees",
          null,
          true,
          ticket.value.token,
        )
      : ticket;
    const plugin = (await window.pal.plugins.list(projectId)).plugins.find(
      (item) => item.manifest.id === "pal.worktrees",
    );
    return {
      imported,
      projectId,
      ticket,
      enabled,
      plugin,
      ui: await window.pal.plugins.uiList(projectId),
    };
  });
  assert.equal(result.ticket.ok, true, JSON.stringify(result));
  assert.equal(result.enabled.ok, true, JSON.stringify(result));
  console.log(
    "admission:",
    JSON.stringify({
      state: result.plugin?.state,
      error: result.plugin?.error,
      ui: result.ui.map((item) => item.id),
    }),
  );
  const created = await page.evaluate(async (projectId) => {
    const session = (await window.pal.conversations.create(projectId)).value;
    const request = {
      id: "pal.worktrees.panel",
      projectId,
      sessionId: session.id,
      locale: "zh-CN",
    };
    const first = await window.pal.plugins.uiRequest(request);
    const action = await window.pal.plugins.uiRequest({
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
        window.pal.plugins.uiRequest({
          id: "pal.worktrees.panel",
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
      await window.pal.plugins.uiRequest({
        id: "pal.worktrees.panel",
        projectId,
        sessionId,
        locale: "zh-CN",
        action: { id: "bind", value: JSON.stringify({ id }) },
      });
      return window.pal.conversations.workspace(projectId, sessionId);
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
        id: "pal.worktrees.panel",
        projectId,
        sessionId,
        locale: "zh-CN",
      };
      const created = await window.pal.plugins.uiRequest({
        ...request,
        action: { id: "new-conversation", value: JSON.stringify({ id }) },
      });
      const newId = (created.value?.data ?? created.data)?.openSessionId;
      const later = await window.pal.plugins.uiRequest(request);
      const workspace = await window.pal.conversations.workspace(
        projectId,
        newId,
      );
      await window.pal.plugins.uiRequest({
        ...request,
        action: { id: "unbind", value: "{}" },
      });
      const original = await window.pal.conversations.workspace(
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
  console.log(
    JSON.stringify({
      projectId: result.projectId,
      sessionId: created.session.id,
      workspace: bound.value,
    }),
  );
} finally {
  if (app) await app.close();
}
