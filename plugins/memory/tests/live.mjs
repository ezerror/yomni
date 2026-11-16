import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HindsightEngine, bankId } from "../src/engine.ts";
import { Memory } from "../src/memory.ts";
import { Store } from "../src/store.ts";

// Opt-in integration test: real Hindsight, real extraction model, real database.
const engine = new HindsightEngine(
  process.env.HINDSIGHT_TEST_URL ?? "http://127.0.0.1:19077",
);
const signal = AbortSignal.timeout(900_000);
const project = `memory-verification-${randomUUID()}`;
const dir = await mkdtemp(join(tmpdir(), "yomni-memory-live-"));
const report = {
  engine: await engine.client.getVersion({ signal }),
  questionOnlySkipped: false,
  projectIsolation: false,
  duplicate: false,
  recall: false,
  restart: false,
  deletion: false,
  automaticRecallMs: null,
};
try {
  const store = new Store(dir);
  await store.load();
  store.config.configured = true;
  const memory = new Memory(store, () => engine);
  await memory.observe({
    projectId: project,
    sessionId: "question-session",
    runId: "question-only",
    outcome: "completed",
    messages: [
      {
        id: "q",
        role: "user",
        text: "请根据项目记忆回答：这个项目使用什么语言？只写语言。",
      },
    ],
  });
  assert.equal(Object.keys(store.sources).length, 0);
  report.questionOnlySkipped = true;
  const event = {
    projectId: project,
    sessionId: "source-session",
    runId: "run-one",
    outcome: "completed",
    messages: [
      {
        id: "u",
        role: "user",
        text: "我的名字是林舟。我偏好深色主题。这个项目使用 TypeScript。以后在这个项目中请记住这些偏好。",
      },
    ],
  };
  await memory.observe(event);
  await memory.observe(event);
  await memory.tick(signal);
  const source = Object.values(store.sources)[0];
  console.log(
    "Real Hindsight accepted the source; waiting for Ollama extraction.",
  );
  let polls = 0;
  while (source.state !== "done") {
    signal.throwIfAborted();
    await delay(2000);
    source.nextAttempt = 0;
    await memory.tick(signal);
    if (++polls % 15 === 0)
      console.log(`Extraction: ${source.state}, attempts=${source.attempts}`);
  }
  const listed = await engine.list(project, 0, signal);
  assert.ok(listed.rows.length > 0, "real extraction produced no facts");
  report.facts = listed.rows.map((row) => row.text);
  assert.equal(Object.keys(store.sources).length, 1);
  report.duplicate = true;
  const other = await engine.list(`${project}-other`, 0, signal);
  assert.equal(other.rows.length, 0);
  report.projectIsolation = true;
  const recalled = await engine.recall(
    project,
    "林舟喜欢什么主题？项目用什么语言？",
    signal,
  );
  assert.ok(recalled.some((row) => /深色|dark|TypeScript/i.test(row.text)));
  report.recall = true;
  const restored = new Store(dir);
  await restored.load();
  const restoredMemory = new Memory(
    restored,
    () =>
      new HindsightEngine(
        process.env.HINDSIGHT_TEST_URL ?? "http://127.0.0.1:19077",
      ),
  );
  await restoredMemory.observe(event);
  assert.equal(Object.keys(restored.sources).length, 1);
  report.restart = true;
  const start = performance.now();
  const context = await restoredMemory.context({
    projectId: project,
    sessionId: "new-session",
    runId: "new-run",
    query: "主题偏好",
    maxChars: 2000,
    signal,
  });
  report.automaticRecallMs = Math.round(performance.now() - start);
  report.automaticRecallReturned = context.length > 0;
  await memory.forget(project, source.id);
  source.nextAttempt = 0;
  await memory.tick(signal);
  assert.equal(source.state, "deleted");
  assert.equal((await engine.list(project, 0, signal)).rows.length, 0);
  report.deletion = true;
  await mkdir("artifacts", { recursive: true });
  await writeFile(
    "artifacts/live-report.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await engine.client
    .deleteBank(bankId(project), { signal: AbortSignal.timeout(15000) })
    .catch(() => {});
  await rm(dir, { recursive: true, force: true });
}
