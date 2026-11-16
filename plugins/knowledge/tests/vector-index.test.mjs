import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { KnowledgeStore } from "../src/store.ts";
import { VectorIndex } from "../src/vector-index.ts";

const waitReady = async (index, project) => {
  for (let count = 0; count < 100; count++) {
    const status = await index.snapshot(project);
    if (["ready", "failed", "empty"].includes(status.status)) return status;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("index did not settle");
};
test("hybrid retrieval finds semantic matches and preserves document locations across restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-vectors-"));
  try {
    const store = new KnowledgeStore(root);
    const doc = await store.create("project", "指南", "# 配置\n\n发布暗号是风铃。");
    const models = {
      listEmbeddings: async () => [{ id: "provider/model", label: "model", provider: "provider" }],
      embed: async (_model, texts) => texts.map((text) => /暗号|口令/.test(text) ? [1, 0] : [0, 1]),
    };
    const index = new VectorIndex(root, store, models, () => {});
    await index.configure("project", "provider/model");
    assert.equal((await waitReady(index, "project")).status, "ready");
    const matches = await index.search("project", await store.list("project"), "口令");
    assert.equal(matches[0].documentId, doc.id);
    assert.match(matches[0].excerpt, /风铃/);
    assert.equal(matches[0].semanticScore, 1);
    const reopened = new VectorIndex(root, new KnowledgeStore(root), models, () => {});
    assert.equal((await waitReady(reopened, "project")).status, "ready");
    assert.equal((await reopened.search("project", await store.list("project"), "口令"))[0].documentId, doc.id);
    await store.save("project", doc.id, doc.version, "指南", "内容已经改变");
    assert.deepEqual(await index.search("project", await store.list("project"), "口令"), []);
    await index.schedule("project");
    assert.equal((await index.snapshot("project")).status, "ready");
    await index.configure("project", "");
    assert.equal((await index.snapshot("project")).status, "disabled");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("failed indexing retains lexical search and can be retried", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-vectors-fail-"));
  try {
    const store = new KnowledgeStore(root);
    await store.create("project", "发布", "验收代号是星河");
    let failing = true;
    const models = { listEmbeddings: async () => [{ id: "model", label: "model", provider: "local" }], embed: async (_model, texts) => { if (failing) throw new Error("offline"); return texts.map(() => [1, 0]); } };
    const index = new VectorIndex(root, store, models, () => {});
    await index.configure("project", "model");
    assert.equal((await waitReady(index, "project")).status, "failed");
    assert.equal((await index.search("project", await store.list("project"), "验收代号")).length, 1);
    failing = false;
    await index.retryFailed("project");
    assert.equal((await waitReady(index, "project")).status, "ready");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("disabling a model during indexing cannot restore its obsolete index", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-vectors-race-"));
  try {
    const store = new KnowledgeStore(root);
    await store.create("project", "指南", "待索引内容");
    let release;
    let started;
    const startedPromise = new Promise((resolve) => { started = resolve; });
    const models = {
      listEmbeddings: async () => [{ id: "model", label: "model", provider: "local" }],
      embed: async (_model, texts) => { started(); await new Promise((resolve) => { release = resolve; }); return texts.map(() => [1, 0]); },
    };
    const index = new VectorIndex(root, store, models, () => {});
    await index.configure("project", "model");
    await startedPromise;
    await index.configure("project", "");
    release();
    await new Promise((resolve) => setTimeout(resolve, 30));
    const reopened = new VectorIndex(root, store, models, () => {});
    assert.equal((await reopened.snapshot("project")).status, "disabled");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("one document failure does not prevent other documents indexing and can be retried alone", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-vectors-partial-"));
  try {
    const store = new KnowledgeStore(root);
    const good = await store.create("p", "正常", "good document");
    const bad = await store.create("p", "待重试", "bad document");
    let failing = true, goodCalls = 0;
    const models = { listEmbeddings: async () => [{ id: "model", label: "model", provider: "local" }], embed: async (_model, texts) => {
      if (texts.some((text) => text.includes("bad")) && failing) throw new Error("offline");
      if (texts.some((text) => text.includes("good"))) goodCalls++;
      return texts.map(() => [1, 0]);
    } };
    const index = new VectorIndex(root, store, models, () => {});
    await index.configure("p", "model");
    let state = await waitReady(index, "p");
    assert.equal(state.status, "failed");
    assert.equal(state.documentStatus[good.id], "ready");
    assert.equal(state.documentStatus[bad.id], "failed");
    assert((await index.search("p", await store.list("p"), "semantic query")).some((item) => item.documentId === good.id));
    const reopened = new VectorIndex(root, new KnowledgeStore(root), models, () => {});
    state = await waitReady(reopened, "p");
    assert.equal(state.documentStatus[good.id], "ready");
    assert.equal(state.documentStatus[bad.id], "failed");
    failing = false;
    await reopened.retryDocument("p", bad.id);
    state = await waitReady(reopened, "p");
    assert.equal(state.status, "ready");
    assert.equal(state.documentStatus[bad.id], "ready");
    assert.equal(goodCalls, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});
