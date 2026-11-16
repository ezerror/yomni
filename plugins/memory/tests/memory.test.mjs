import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { Memory } from "../src/memory.ts";
import { bankId, sourceId } from "../src/engine.ts";

const event = (run = "r1", project = "project-a") => ({
  projectId: project,
  sessionId: "session-one",
  runId: run,
  outcome: "completed",
  messages: [
    { id: "u1", role: "user", text: "我喜欢深色主题，项目使用 TypeScript。" },
    { id: "a1", role: "assistant", text: "用户喜欢红色，这是我的猜测。" },
  ],
});
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "yomni-memory-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  await store.load();
  store.config.configured = true;
  const calls = [];
  const notifications = [];
  let status = "completed";
  const engine = {
    retain: async (source) => {
      calls.push({ ...source });
      return source.operation;
    },
    operation: async () => status,
    remove: async () => {
      calls.push("delete");
    },
    recall: async (project) => [
      {
        id: "fact",
        text: "偏好深色主题",
        date: "2026-10-24",
        document: sourceId(project, "r1"),
        type: "world",
        entities: [],
      },
    ],
  };
  return {
    dir,
    store,
    calls,
    notifications,
    engine,
    memory: new Memory(
      store,
      () => engine,
      () => notifications.push(true),
    ),
    setStatus: (value) => {
      status = value;
    },
    signal: new AbortController().signal,
  };
}
test("configuration gates recording and automatic recall", async (t) => {
  const f = await fixture(t);
  let recalls = 0;
  f.engine.recall = async () => {
    recalls++;
    return [];
  };
  f.store.config.configured = false;
  await f.memory.observe(event());
  f.store.config.configured = true;
  f.store.config.automatic = false;
  await f.memory.observe(event());
  await f.memory.tick(f.signal);
  assert.equal(Object.keys(f.store.sources).length, 0);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(
    await f.memory.context({
      projectId: "project-a",
      query: "主题偏好",
      maxChars: 1000,
      signal: f.signal,
    }),
    [],
  );
  assert.equal(recalls, 0);
});

test("disabling automatic recording pauses queued extraction and still permits deletion", async (t) => {
  const f = await fixture(t);
  await f.memory.observe(event());
  const source = Object.values(f.store.sources)[0];
  f.store.config.automatic = false;
  await f.memory.tick(f.signal);
  assert.equal(source.state, "pending");
  assert.equal(f.calls.length, 0);
  await f.memory.forgetSession(source.project, source.session);
  await f.memory.tick(f.signal);
  assert.equal(source.state, "deleted");
  assert.deepEqual(f.calls, ["delete"]);
});

test("duplicate and concurrent observations persist once; never extract assistant guesses", async (t) => {
  const f = await fixture(t);
  await Promise.all(Array.from({ length: 8 }, () => f.memory.observe(event())));
  await f.memory.tick(f.signal);
  assert.equal(f.calls.length, 1);
  assert.equal(Object.keys(f.store.sources).length, 1);
  assert.doesNotMatch(f.calls[0].text, /红色/);
  const restarted = new Store(f.dir);
  await restarted.load();
  const restored = new Memory(restarted, () => f.engine);
  await restored.observe(event());
  assert.equal(Object.keys(restarted.sources).length, 1);
});
test("question-only runs do not create sources or reach the extractor", async (t) => {
  const f = await fixture(t);
  const questions = [
    "青檐计划的验收代号是什么？只回答代号，不调用工具。",
    "请根据项目记忆回答：青檐计划的验收代号是什么？只写代号。",
    "青檐计划的验收代号是什么。",
    "青檐计划的验收代号是什么？只回答代号。”",
    "请先用 memory_search 搜索青檐计划的验收代号，再回答",
    "What is the acceptance code?",
  ];
  for (const [index, text] of questions.entries()) {
    await f.memory.observe({
      ...event(`question-${index}`),
      messages: [{ id: `u${index}`, role: "user", text }],
    });
  }
  await f.memory.tick(f.signal);
  assert.equal(Object.keys(f.store.sources).length, 0);
  assert.equal(f.calls.length, 0);
});
test("mixed runs retain asserted facts without the adjacent question or reply instruction", async (t) => {
  const f = await fixture(t);
  await f.memory.observe({
    ...event("mixed"),
    messages: [
      {
        id: "u1",
        role: "user",
        text: "青檐计划的验收代号是蓝杉十七。验收代号是什么？只回答代号。",
      },
    ],
  });
  await f.memory.tick(f.signal);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].text, "青檐计划的验收代号是蓝杉十七。");
});
test("lost retain response retries the same upstream idempotency key", async (t) => {
  const f = await fixture(t);
  await f.memory.observe(event());
  const source = Object.values(f.store.sources)[0];
  const operation = source.operation;
  f.engine.retain = async (source) => {
    f.calls.push(source.operation);
    if (f.calls.length === 1) throw Error("connection lost after acceptance");
    return source.operation;
  };
  await f.memory.tick(f.signal);
  source.nextAttempt = 0;
  await f.memory.tick(f.signal);
  assert.deepEqual(f.calls, [operation, operation]);
  assert.equal(source.state, "submitted");
});
test("pending and processing polls persist their schedule without notifying unchanged UI", async (t) => {
  const f = await fixture(t);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  await f.memory.observe(event());
  await f.memory.tick(f.signal);
  const source = Object.values(f.store.sources)[0];
  assert.equal(f.notifications.length, 2);
  let polls = 0;
  for (const status of ["pending", "processing", "pending", "processing"]) {
    f.engine.operation = async () => {
      polls++;
      return status;
    };
    now += 2_000;
    await f.memory.tick(f.signal);
    assert.equal(source.state, "submitted");
    assert.equal(source.nextAttempt, now + 2_000);
    assert.equal(f.notifications.length, 2);
    const persisted = new Store(f.dir);
    await persisted.load();
    assert.equal(persisted.sources[source.id].nextAttempt, now + 2_000);
    const previousPolls = polls;
    await f.memory.tick(f.signal);
    assert.equal(polls, previousPolls);
  }
  assert.equal(polls, 4);
});
test("extraction transitions notify while internal retry counters stay silent", async (t) => {
  const f = await fixture(t);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  await f.memory.observe(event());
  await f.memory.tick(f.signal);
  const source = Object.values(f.store.sources)[0];
  assert.equal(f.notifications.length, 2);
  now += 2_000;
  f.setStatus("failed");
  await f.memory.tick(f.signal);
  assert.equal(source.state, "pending");
  assert.equal(source.attempts, 1);
  assert.equal(source.nextAttempt, now + 4_000);
  assert.equal(f.notifications.length, 3);

  const retain = f.engine.retain;
  f.engine.retain = async () => {
    throw new Error("Service unavailable");
  };
  now += 4_000;
  await f.memory.tick(f.signal);
  assert.equal(source.state, "pending");
  assert.equal(source.attempts, 2);
  assert.equal(source.nextAttempt, now + 8_000);
  assert.equal(f.notifications.length, 3);
  const persisted = new Store(f.dir);
  await persisted.load();
  assert.equal(persisted.sources[source.id].attempts, 2);
  assert.equal(persisted.sources[source.id].nextAttempt, now + 8_000);

  f.engine.retain = retain;
  now += 8_000;
  await f.memory.tick(f.signal);
  assert.equal(source.state, "submitted");
  assert.equal(source.attempts, 0);
  assert.equal(f.notifications.length, 4);
  f.setStatus("completed");
  now += 2_000;
  await f.memory.tick(f.signal);
  assert.equal(source.state, "done");
  assert.equal(source.text, "");
  assert.equal(f.notifications.length, 5);
  await f.memory.tick(f.signal);
  assert.equal(f.notifications.length, 5);
});
test("deletion waits for in-flight extraction and tombstones prevent replay resurrection", async (t) => {
  const f = await fixture(t);
  await f.memory.observe(event());
  await f.memory.tick(f.signal);
  const source = Object.values(f.store.sources)[0];
  f.setStatus("processing");
  await f.memory.forget(source.project, source.id);
  assert.equal(f.notifications.length, 3);
  await f.memory.tick(f.signal);
  assert.equal(f.calls.includes("delete"), false);
  assert.equal(f.notifications.length, 3);
  const context = {
    projectId: source.project,
    sessionId: "another-session",
    runId: "r2",
    query: "主题",
    maxChars: 1000,
    signal: f.signal,
  };
  assert.deepEqual(await f.memory.context(context), []);
  f.setStatus("completed");
  source.nextAttempt = 0;
  await f.memory.tick(f.signal);
  assert.equal(source.state, "deleted");
  assert.equal(source.text, "");
  assert.equal(source.label, "");
  assert.equal(f.notifications.length, 4);
  await f.memory.observe(event());
  assert.equal(source.state, "deleted");
});
test("project scope, cross-session recall, character budget and cancellation", async (t) => {
  const f = await fixture(t);
  await f.memory.observe(event());
  assert.notEqual(bankId("project-a"), bankId("project-b"));
  const request = {
    projectId: "project-a",
    sessionId: "different-session",
    runId: "new",
    query: "主题偏好",
    maxChars: 200,
    signal: f.signal,
  };
  const context = await f.memory.context(request);
  assert.match(context[0].text, /深色/);
  assert.ok(context[0].text.length <= 200);
  await assert.rejects(
    f.memory.forget("project-b", sourceId("project-a", "r1")),
  );
  f.engine.recall = async (_project, _query, signal) => {
    signal.throwIfAborted();
    return [];
  };
  assert.deepEqual(
    await f.memory.context({ ...request, signal: AbortSignal.abort() }),
    [],
  );
});
test("failed runs are skipped and truncated source provenance is retained", async (t) => {
  const f = await fixture(t);
  await f.memory.observe({ ...event(), outcome: "failed" });
  assert.equal(Object.keys(f.store.sources).length, 0);
  await f.memory.observe({ ...event(), truncated: true });
  assert.equal(Object.values(f.store.sources)[0].truncated, true);
});
test("corrupt persisted state is reported instead of overwritten", async (t) => {
  const f = await fixture(t);
  await writeFile(join(f.dir, "memory.json"), "broken");
  await assert.rejects(new Store(f.dir).load());
});
