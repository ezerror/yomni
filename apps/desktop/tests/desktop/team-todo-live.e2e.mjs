import { _electron as electron, expect } from "@playwright/test";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import assert from "node:assert/strict";
import { accountPage, setupAdministrator } from "./account-pages.mjs";

// Opt-in, paid live-model smoke test. Secrets stay encrypted in a disposable profile file.
// No response scripting and no instruction in the task to delegate: the selected team must do so.
const plugin =
  process.env.YOMNI_EXECUTOR_PLUGIN ?? process.env.PAL_EXECUTOR_PLUGIN;
const modelsFile =
  process.env.YOMNI_LIVE_MODELS_FILE ?? process.env.PAL_LIVE_MODELS_FILE;
const profileId =
  process.env.YOMNI_LIVE_PROFILE_ID ?? process.env.PAL_LIVE_PROFILE_ID;
if (!plugin || !modelsFile || !profileId)
  throw new Error(
    "Set YOMNI_EXECUTOR_PLUGIN, YOMNI_LIVE_MODELS_FILE and YOMNI_LIVE_PROFILE_ID",
  );
const stored = JSON.parse(await readFile(modelsFile, "utf8")).find(
  (p) => p.id === profileId,
);
assert.ok(stored?.enabled, "The selected live profile must be enabled");
const data = await mkdtemp(join(tmpdir(), "pal-team-todo-"));
const artifacts = resolve("artifacts/desktop", `team-todo-${Date.now()}`);
const workspace = join(data, "todo-workspace");
const root = join(data, "fixture-plugins");
await Promise.all([
  mkdir(artifacts, { recursive: true }),
  mkdir(workspace),
  mkdir(root),
]);
for (const name of ["default-agent", "filesystem"])
  await cp(resolve("artifacts/product-plugins", name), join(root, name), {
    recursive: true,
  });
await mkdir(join(root, "agents"));
for (const name of ["package.json", "pal-manifest.json", "dist"])
  await cp(join(plugin, name), join(root, "agents", name), { recursive: true });
// Optionally exercise existing user-edited roles, without changing the original library.
if (
  process.env.YOMNI_LIVE_AGENT_LIBRARY ??
  process.env.PAL_LIVE_AGENT_LIBRARY
) {
  await mkdir(join(data, "plugin-storage", "pal.agents"), { recursive: true });
  await cp(
    process.env.YOMNI_LIVE_AGENT_LIBRARY ?? process.env.PAL_LIVE_AGENT_LIBRARY,
    join(data, "plugin-storage", "pal.agents", "agents.json"),
  );
}
let app;
let page;
let snapshot;
try {
  // Windows Chromium safeStorage uses the DPAPI-protected key in Local State.
  // Copy only encrypted-key metadata, never browser sessions or decrypted API keys.
  if (process.platform === "win32") {
    const local = JSON.parse(
      await readFile(join(dirname(modelsFile), "Local State"), "utf8"),
    );
    await writeFile(
      join(data, "Local State"),
      JSON.stringify({ os_crypt: local.os_crypt }),
    );
  }
  await writeFile(join(data, "models.json"), JSON.stringify([stored]));
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      YOMNI_TEST_DATA: data,
      YOMNI_PLUGINS_DIR: root,
      ELECTRON_RENDERER_URL: "",
    },
  });
  app.process().stderr.on("data", (chunk) => {
    const text = chunk.toString();
    const failure = text.match(/Executor policy preparation failed[^\r\n]*/);
    if (failure) console.error(failure[0]);
  });
  page = await setupAdministrator(app, await accountPage(app), {
    username: "live-team-test",
    password: "isolated-fixture-password",
  });
  await app.evaluate(({ dialog }, directory) => {
    dialog.showMessageBox = async () => ({
      response: 1,
      checkboxChecked: false,
    });
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [directory],
    });
  }, workspace);
  for (const id of ["pal.default-agent", "pal.filesystem", "pal.agents"]) {
    const result = await page.evaluate(async (id) => {
      const ticket = await window.pal.plugins.prepareEnable(id, true);
      return ticket.ok
        ? window.pal.plugins.setEnabled(id, true, ticket.value.token)
        : ticket;
    }, id);
    assert.equal(result.ok, true, `${id} could not be enabled`);
  }
  await page.evaluate(() => window.pal.projects.importDirectory());
  const project = await page.evaluate(() => window.pal.projects.list());
  const projectId = project.items.find(
    (p) => p.path.replaceAll("\\", "/") === workspace.replaceAll("\\", "/"),
  )?.id;
  assert.ok(projectId, "Isolated project must be imported");
  const sessionId = await page.evaluate(
    async ({ projectId, profileId, model }) => {
      const draft = await window.pal.conversations.create(projectId);
      if (!draft.ok) throw new Error("Cannot create test conversation");
      const result = await window.pal.runs.start({
        projectId,
        sessionId: draft.value.id,
        content:
          "创建一个 Todo 应用。使用单个 index.html，原生 HTML/CSS/JavaScript，实现新增、编辑、删除、完成切换、全部/未完成/已完成筛选和 localStorage 持久化。直接采用合理默认值完成，不需要向我提问。",
        executor: { source: "pal.agents.source", id: "engineering" },
        selection: { profileId, model, reasoningEffort: "none" },
      });
      if (!result.ok) throw new Error(result.error.message);
      return draft.value.id;
    },
    {
      projectId,
      profileId,
      model:
        (process.env.YOMNI_LIVE_MODEL ?? process.env.PAL_LIVE_MODEL) ||
        stored.defaultModel,
    },
  );
  let reported = "";
  await expect
    .poll(
      async () => {
        await page.evaluate(async () => {
          for (const approval of await window.pal.approvals.list())
            await window.pal.approvals.resolve(approval.id, true);
        });
        snapshot = (
          await page.evaluate(
            (id) => window.pal.conversations.get(id),
            sessionId,
          )
        ).value;
        const calls = snapshot.messages
          .flatMap((m) => m.toolCalls ?? [])
          .map((c) => c.name);
        const progress = `${snapshot.run?.status}: ${calls.length} tool calls; latest: ${calls.at(-1) ?? "none"}`;
        if (progress !== reported) {
          console.log(progress);
          reported = progress;
        }
        return ["completed", "failed", "cancelled"].includes(
          snapshot.run?.status,
        );
      },
      { timeout: 300000, intervals: [1000, 2000, 3000] },
    )
    .toBe(true);
  const conversations = (
    await page.evaluate((id) => window.pal.conversations.list(id), projectId)
  ).value;
  const children = conversations.filter(
    (c) => c.delegationSource?.parentSessionId === sessionId,
  );
  await writeFile(
    join(artifacts, "conversation.json"),
    JSON.stringify(snapshot, null, 2),
  );
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      {
        status: snapshot.run?.status,
        children: children.map((c) => ({
          id: c.id,
          name: c.delegationSource.agentName,
        })),
        data,
        workspace,
      },
      null,
      2,
    ),
  );
  assert.equal(snapshot.run?.status, "completed", snapshot.run?.error);
  assert.deepEqual(snapshot.executionBinding.execution.limits, {});
  assert.ok(
    children.length > 0,
    "The model must autonomously delegate at least one task",
  );
  assert.ok(
    snapshot.messages.some((m) => m.delegationReport),
    "The lead must receive a child report",
  );
  const html = await readFile(join(workspace, "index.html"), "utf8");
  assert.ok(html.includes("localStorage"), "Todo must implement persistence");
  await cp(join(workspace, "index.html"), join(artifacts, "index.html"));
  console.log(
    `Live team Todo passed with ${children.length} child task(s): ${artifacts}`,
  );
} catch (error) {
  if (snapshot)
    await writeFile(
      join(artifacts, "incomplete-conversation.json"),
      JSON.stringify(snapshot, null, 2),
    );
  console.error(
    `Live test incomplete; artifacts: ${artifacts}; isolated data: ${data}`,
  );
  throw error;
} finally {
  try {
    await app?.close();
  } finally {
    await rm(join(data, "models.json"), { force: true });
    await rm(join(data, "Local State"), { force: true });
  }
}
