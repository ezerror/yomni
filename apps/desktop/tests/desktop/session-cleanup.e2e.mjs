import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import {
  glob,
  mkdir,
  mkdtemp,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import assert from "node:assert/strict";
import { workspacePage } from "./account-pages.mjs";
import { enableDefaultAgent } from "./agent-runtime.mjs";

// Real locked plugins and deletion replay; model responses stay on a local fixture.
if (!(process.env.YOMNI_PLUGINS_DIR))
  throw new Error("Set YOMNI_PLUGINS_DIR");
const artifacts = resolve("artifacts/desktop", `session-cleanup-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
const data = await mkdtemp(join(artifacts, "profile-"));
const requests = [],
  errors = [],
  stderr = [];
const server = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  requests.push(body);
  res.writeHead(200, { "content-type": "text/event-stream" });
  const done = body.messages.at(-1)?.role === "tool";
  if (!done)
    assert(body.tools.some((tool) => tool.function.name === "todo_manage"));
  const choice = done
    ? { delta: { content: "Task saved." }, finish_reason: "stop" }
    : {
        delta: {
          tool_calls: [
            {
              index: 0,
              id: `call_${requests.length}`,
              type: "function",
              function: {
                name: "todo_manage",
                arguments: JSON.stringify({
                  action: "add",
                  content: "Cleanup acceptance task",
                }),
              },
            },
          ],
        },
        finish_reason: "tool_calls",
      };
  res.end(`data: ${JSON.stringify({ choices: [choice] })}\n\ndata: [DONE]\n\n`);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const env = {
  ...process.env,
  YOMNI_TEST_DATA: data,
  YOMNI_DATA_DIR: data,
  YOMNI_TEST_CLOSE_DIALOG: "1",
  YOMNI_DEFAULT_CONFIG: resolve("config/default.yml"),
  YOMNI_TRUSTED_CORE_PLUGINS_DIR:
    process.env.YOMNI_PLUGINS_DIR,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app, page;
async function launch(fresh) {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env,
  });
  app.process().stderr?.on("data", (chunk) => stderr.push(String(chunk)));
  await app.context().addInitScript(() => {
    if (!localStorage.getItem("yomni.locale"))
      localStorage.setItem("yomni.locale", "en");
  });
  const account = await app.firstWindow();
  await account.waitForFunction(() => !!window.yomni?.userAccounts);
  await account.evaluate(async (fresh) => {
    if (fresh)
      await window.yomni.userAccounts.setup({
        username: "cleanup",
        displayName: "Cleanup",
        password: "cleanup-fixture-123",
      });
    else if (!(await window.yomni.userAccounts.session()).user)
      await window.yomni.userAccounts.login("cleanup", "cleanup-fixture-123");
  }, fresh);
  page = await workspacePage(app);
  page.on("pageerror", (error) => errors.push(error.message));
  await expect(page.locator(".workspace")).toBeVisible();
}
async function setPlugin(id, enabled) {
  const result = await page.evaluate(
    async ({ id, enabled }) => {
      const ticket = await window.yomni.plugins.prepareEnable(id, enabled);
      if (!ticket.ok) return ticket;
      return window.yomni.plugins.setEnabled(id, enabled, ticket.value.token);
    },
    { id, enabled },
  );
  assert.equal(result.ok, true, JSON.stringify(result));
}
async function createTasks(profileId) {
  return page.evaluate(async (profileId) => {
    const draft = await window.yomni.conversations.create("default");
    if (!draft.ok) throw new Error(draft.error.message);
    const sessionId = draft.value.id;
    await new Promise(async (done, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error("Fixture run timed out"));
      }, 30000);
      const off = window.yomni.runs.onEvent((event) => {
        if (
          event.sessionId !== sessionId ||
          !["run.completed", "run.failed"].includes(event.type)
        )
          return;
        clearTimeout(timer);
        off();
        if (event.type === "run.failed") reject(new Error(event.message));
        else done();
      });
      const result = await window.yomni.runs.start({
        sessionId,
        projectId: "default",
        content: "Save a task for deletion acceptance.",
        selection: { profileId, model: "fixture", reasoningEffort: "none" },
      });
      if (!result.ok) {
        clearTimeout(timer);
        off();
        reject(new Error(result.error.message));
      }
    });
    const conversation = await window.yomni.conversations.get(sessionId);
    if (
      !conversation.ok ||
      !conversation.value?.messages.some((message) =>
        message.toolCalls?.some((call) => call.name === "todo_manage"),
      )
    )
      throw new Error("Missing real TODO execution");
    return sessionId;
  }, profileId);
}
const exists = (path) =>
  stat(path).then(
    () => true,
    (error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
try {
  await launch(true);
  await enableDefaultAgent(app, page);
  await setPlugin("yomni.todo", true);
  await setPlugin("yomni.git", true);
  const profile = await page.evaluate(async (url) => {
    await window.yomni.approvals.setMode("full");
    await window.yomni.tools.setLoadingMode(["todo_manage"], "resident");
    return window.yomni.models.saveProfile({
      name: "Cleanup fixture",
      protocol: "openai-chat",
      baseUrl: url,
      apiKey: "fixture",
      defaultModel: "fixture",
      models: ["fixture"],
      enabled: true,
    });
  }, `http://127.0.0.1:${server.address().port}`);
  const removed = await createTasks(profile.id),
    retained = await createTasks(profile.id),
    deferred = await createTasks(profile.id);
  const directories = await Array.fromAsync(
    glob("**/plugins/storage/yomni.todo", { cwd: data }),
  );
  assert.equal(
    directories.length,
    1,
    "Expected one isolated account TODO store",
  );
  const store = resolve(data, directories[0]);
  const taskPath = (id) =>
    join(store, `${createHash("sha256").update(id).digest("hex")}.json`);
  const reviewPath = (id) =>
    join(
      dirname(store),
      "yomni.git",
      "turn-changes",
      createHash("sha256").update(id).digest("hex"),
    );
  // Seed provider-owned review records; filesystem capture has its own integration suite.
  for (const id of [removed, retained, deferred]) {
    await mkdir(reviewPath(id), { recursive: true });
    await writeFile(
      join(reviewPath(id), "latest.json"),
      JSON.stringify({ runId: "fixture" }),
    );
    await writeFile(
      join(
        reviewPath(id),
        `${createHash("sha256").update("fixture").digest("hex")}.json`,
      ),
      JSON.stringify({
        sessionId: id,
        projectId: "default",
        runId: "fixture",
        files: [],
      }),
    );
  }
  for (const id of [removed, retained, deferred])
    assert.equal(
      JSON.parse(await readFile(taskPath(id), "utf8"))[0].content,
      "Cleanup acceptance task",
    );
  let result = await page.evaluate(
    (id) => window.yomni.conversations.delete(id, false),
    removed,
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  await expect.poll(() => exists(taskPath(removed))).toBe(false);
  await expect.poll(() => exists(reviewPath(removed))).toBe(false);
  await setPlugin("yomni.todo", false);
  await setPlugin("yomni.git", false);
  result = await page.evaluate(
    (id) => window.yomni.conversations.delete(id, true),
    deferred,
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  assert(
    await exists(taskPath(deferred)),
    "Disabled plugin must defer cleanup",
  );
  assert(await exists(reviewPath(deferred)));
  // Let disabled panels finish their queued refresh before a clean restart.
  await page.waitForTimeout(600);
  await app.close();
  app = undefined;
  await launch(false);
  assert(
    await exists(taskPath(deferred)),
    "Deferred cleanup must survive restart",
  );
  assert(await exists(reviewPath(deferred)));
  await setPlugin("yomni.todo", true);
  await setPlugin("yomni.git", true);
  await expect
    .poll(() => exists(taskPath(deferred)), { timeout: 15000 })
    .toBe(false);
  await expect.poll(() => exists(reviewPath(deferred))).toBe(false);
  assert(!(await exists(taskPath(removed))));
  assert(!(await exists(reviewPath(removed))));
  assert(await exists(taskPath(retained)));
  assert(await exists(reviewPath(retained)));
  for (const id of [removed, deferred]) {
    const value = await page.evaluate(
      (id) => window.yomni.conversations.get(id),
      id,
    );
    assert(value.ok && value.value === null);
  }
  const plugins = await page.evaluate(() => window.yomni.plugins.list(null));
  for (const id of ["yomni.memory", "yomni.worktrees"])
    assert.equal(
      plugins.plugins.find((plugin) => plugin.manifest.id === id)?.manifest
        .author,
      "Yomni",
    );
  await page.locator('[data-workbench-id="plugins"]').click();
  await expect(page.locator(".extension-manager")).toBeVisible();
  await page
    .locator(".extension-manager")
    .getByText("Memory", { exact: true })
    .first()
    .click();
  await expect(page.locator(".yomni-extension-detail-header")).toBeVisible();
  await expect(page.locator(".yomni-extension-detail-header")).toContainText(
    "Yomni",
  );
  await page.locator(".yomni-extension-detail-header").scrollIntoViewIfNeeded();
  await page.waitForTimeout(250);
  await page.screenshot({
    path: join(artifacts, "memory-author-light.png"),
    animations: "disabled",
  });
  await page.evaluate(() =>
    localStorage.setItem(
      "yomni.theme",
      JSON.stringify({ mode: "dark", lightThemeId: "yomni", darkThemeId: "yomni" }),
    ),
  );
  await page.reload();
  await page.locator('[data-workbench-id="plugins"]').click();
  await page
    .locator(".extension-manager")
    .getByText("Worktrees", { exact: true })
    .first()
    .click();
  await expect(page.locator(".yomni-extension-detail-header")).toContainText(
    "Yomni",
  );
  await page.setViewportSize({ width: 760, height: 800 });
  await page.locator(".yomni-extension-detail-header").scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await page.screenshot({
    path: join(artifacts, "worktrees-author-dark-narrow.png"),
    animations: "disabled",
  });
  assert.deepEqual(errors, []);
  assert.equal(requests.length, 6);
  await app.close();
  app = undefined;
  assert(!stderr.join("").includes("Error occurred in handler"));
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      {
        removed,
        retained,
        deferred,
        requests: requests.length,
        errors,
        stderr,
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ artifacts, requests: requests.length, errors }));
} catch (error) {
  await writeFile(
    join(artifacts, "failure.json"),
    JSON.stringify(
      { error: String(error.stack ?? error), errors, stderr },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await app?.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}
