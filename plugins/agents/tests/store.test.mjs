import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentStore } from "../src/store.ts";
import { settingsCommands } from "../src/ui.ts";

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "yomni-agents-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new AgentStore(directory);
  await store.load();
  return { store, directory };
}

test("source listeners receive only committed personal or project edits and can unsubscribe", async (t) => {
  const { store } = await fixture(t);
  const changes = [];
  const close = store.onChanged((projectId) => changes.push(projectId));
  await store.change("a", "project", 0, (rows) => {
    rows.push({ ...store.snapshot(null).rows[0], name: "Project agent" });
  });
  await assert.rejects(
    store.change("b", "project", 0, () => {}),
    /配置已在/,
  );
  assert.deepEqual(changes, ["a"]);
  await store.change(null, "personal", 1, (rows) => {
    rows[0].name = "Personal agent";
  });
  assert.deepEqual(changes, ["a", null]);
  close();
  await store.change("b", "project", 2, () => {});
  assert.deepEqual(changes, ["a", null]);
});
test("project overrides stay local and archived members block new team resolution", async (t) => {
  const { store } = await fixture(t);
  const reviewer = store
    .snapshot("a")
    .rows.find((row) => row.id === "reviewer");
  await store.change("a", "project", 0, (rows) =>
    rows.push({ ...reviewer, prompt: "Project review", archived: true }),
  );
  assert.equal(store.resolve("b", "reviewer").role.prompt, reviewer.prompt);
  assert.throws(() => store.resolve("a", "engineering"), /不可用成员/);
  await store.change("a", "project", 1, (rows) => rows.splice(0, 1));
  assert.equal(store.resolve("a", "engineering").members.length, 3);
});
test("concurrent stale edits cannot overwrite a committed edit, and a restart retains it", async (t) => {
  const { store, directory } = await fixture(t);
  const results = await Promise.allSettled([
    store.change("a", "personal", 0, (rows) => {
      rows[0].name = "Saved";
    }),
    store.change("a", "personal", 0, (rows) => {
      rows[0].name = "Stale";
    }),
  ]);
  assert.deepEqual(
    results.map((result) => result.status),
    ["fulfilled", "rejected"],
  );
  const restarted = new AgentStore(directory);
  await restarted.load();
  assert.equal(restarted.snapshot("a").rows[0].name, "Saved");
});
test("invalid edits are atomic and resolved team definitions do not mutate with configuration", async (t) => {
  const { store } = await fixture(t);
  const snapshot = store.resolve("a", "engineering");
  await assert.rejects(
    store.change("a", "personal", 0, (rows) => {
      rows[0].name = "";
    }),
    /请检查/,
  );
  assert.equal(store.snapshot("a").revision, 0);
  await store.change("a", "personal", 0, (rows) => {
    rows.find((row) => row.id === "reviewer").prompt = "New instructions";
  });
  assert.notEqual(
    snapshot.members.find((row) => row.id === "reviewer").prompt,
    "New instructions",
  );
});

test("whole-profile personal saves work without a project and retain long prompts and effective limits", async (t) => {
  const { store, directory } = await fixture(t);
  const { scope, ...profile } = store.snapshot(null).rows[0];
  const saved = {
    ...profile,
    name: "我的审查员",
    prompt: "a".repeat(32000),
    icon: "compass",
    limits: { maxSteps: 12, maxTokens: 2400, maxDurationMs: 45000 },
    selection: {
      profileId: "model-profile",
      model: "chosen-model",
      reasoningEffort: "high",
    },
  };
  await store.save(null, scope, 0, saved);
  const restarted = new AgentStore(directory);
  await restarted.load();
  assert.equal(restarted.snapshot(null).rows[0].prompt.length, 32000);
  const definition = restarted.resolve("a", profile.id);
  assert.equal(definition.icon, "compass");
  assert.deepEqual(definition.role.limits, saved.limits);
  assert.deepEqual(definition.role.selection, saved.selection);
  await assert.rejects(store.save(null, "project", 1, saved), /请先选择项目/);
  assert.equal(store.snapshot(null).revision, 1);
});

test("invalid model or limit changes leave the previous profile intact", async (t) => {
  const { store } = await fixture(t);
  const { scope, ...profile } = store.snapshot(null).rows[0];
  for (const selection of [
    null,
    {},
    { profileId: "x", model: "", reasoningEffort: "medium" },
    { profileId: "x", model: "m", reasoningEffort: "invalid" },
  ]) {
    await assert.rejects(
      store.save(null, scope, 0, { ...profile, selection }),
      /模型配置无效/,
    );
  }
  for (const limits of [
    null,
    [],
    { maxSteps: 0 },
    { maxTokens: -1 },
    { maxDurationMs: 1.5 },
    { unsupported: 10 },
  ]) {
    await assert.rejects(
      store.save(null, scope, 0, { ...profile, limits }),
      /运行限制/,
    );
  }
  assert.equal(store.snapshot(null).revision, 0);
  assert.equal(store.resolve("a", profile.id).role.selection, undefined);
});

test("settings mutations respect personal versus project sources and retain independent copies", async (t) => {
  const { store } = await fixture(t);
  const original = store.snapshot(null).rows[0];
  await store.mutate("a", "personal", 0, original.id, "override");
  const { scope, ...project } = store.snapshot("a").rows[0];
  await store.save("a", scope, 1, { ...project, name: "项目审查员" });
  await store.mutate("a", "personal", 2, original.id, "copy");
  const copied = store.snapshot(null).rows.at(-1);
  assert.equal(copied.name, `${original.name} Copy`);
  assert.notEqual(copied.id, original.id);
  assert.equal(store.snapshot("a").rows[0].name, "项目审查员");
  await store.mutate("a", "project", 3, original.id, "archive");
  assert.equal(store.snapshot("a").rows[0].archived, true);
  assert.equal(store.snapshot(null).rows[0].archived, false);
  await store.mutate("a", "project", 4, original.id, "reset");
  assert.equal(store.snapshot("a").rows[0].name, original.name);
  await assert.rejects(
    store.mutate(null, "personal", 5, original.id, "override"),
    /请先选择项目/,
  );
  await assert.rejects(
    store.mutate("a", "personal", 5, original.id, "reset"),
    /不是项目覆盖/,
  );
});

test("copy naming follows the operation locale without rewriting original content", async (t) => {
  const { store } = await fixture(t);
  const original = store.snapshot(null).rows[0];
  await store.mutate(null, "personal", 0, original.id, "copy", "zh-CN");
  assert.equal(store.snapshot(null).rows.at(-1).name, `${original.name} 副本`);
  assert.deepEqual(store.snapshot(null).rows[0], original);
});

test("settings commands surface failures instead of reporting success and read options before writing", async (t) => {
  const { store } = await fixture(t);
  let failOptions = false;
  let invalidations = 0;
  const options = { tools: [], models: [] };
  const host = {
    invalidateUi: () => {
      invalidations++;
    },
    services: {
      delegation: {
        call: async (method, input) => {
          assert.equal(method, "options");
          assert.equal(input.args[0], undefined);
          if (failOptions) throw new Error("sensitive backend failure");
          return options;
        },
      },
    },
  };
  const commands = settingsCommands(
    host,
    store,
    ["read", "save", "mutate"].map((action) => ({
      id: `yomni.agents.settings.${action}`,
      title: action,
    })),
  );
  const context = {
    signal: new AbortController().signal,
    sessionId: "",
    runId: "",
  };
  const read = await commands[0].run({}, { context });
  assert.equal(invalidations, 0);
  assert.equal(read.projectId, null);
  assert.deepEqual(read.options, options);
  const { scope, ...profile } = read.rows[0];
  const saved = await commands[1].run(
    { revision: 0, scope, profile: { ...profile, name: "已保存" } },
    { context },
  );
  assert.equal(saved.rows[0].name, "已保存");
  assert.equal(invalidations, 1);
  await assert.rejects(
    commands[1].run({ revision: 0, scope, profile }, { context }),
    /Configuration changed in another window/,
  );
  await assert.rejects(
    commands[1].run(
      { revision: 0, scope, profile },
      { context, request: { locale: "zh-CN" } },
    ),
    /配置已在其他窗口更新/,
  );
  failOptions = true;
  await assert.rejects(
    commands[1].run({ revision: 1, scope, profile }, { context }),
    /Could not complete the action/,
  );
  assert.equal(store.snapshot(null).revision, 1);
  assert.equal(store.snapshot(null).rows[0].name, "已保存");
  assert.equal(invalidations, 1);
  failOptions = false;
  const archived = await commands[2].run(
    { revision: 1, scope, id: profile.id, operation: "archive" },
    { context },
  );
  assert.equal(archived.rows[0].archived, true);
  assert.equal(invalidations, 2);
});
