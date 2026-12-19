import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname, basename, resolve } from "node:path";
import test from "node:test";
import { KnowledgeStore } from "../src/store.ts";
import { VectorIndex } from "../src/vector-index.ts";

const until = async (check) => {
  for (let i = 0; i < 150; i++) {
    const value = await check();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw Error("Index did not reach the expected state");
};
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "yomni-index-progress-"));
  return {
    store: new KnowledgeStore(root),
    root,
    close: async () => {
      assert.equal(dirname(resolve(root)), resolve(tmpdir()));
      assert(basename(root).startsWith("yomni-index-progress-"));
      await rm(root, { recursive: true, force: true });
    },
  };
}
const model = { id: "vector", label: "Vector", provider: "Local" };

test("a reopened library counts the current version through concurrent reads, edits and removal", async () => {
  const f = await fixture();
  try {
    const doc = await f.store.create("project", "title", "one");
    const reopened = new KnowledgeStore(f.root);
    const index = new VectorIndex(f.root, reopened, undefined, () => {});
    const [list, progress] = await Promise.all([reopened.list("project"), index.snapshot("project")]);
    assert.equal(list[0].id, doc.id);
    assert.equal(progress.summary.totalChunks, 1);
    const changed = await reopened.save("project", doc.id, doc.version, "title", "x".repeat(3500));
    assert.equal((await index.snapshot("project")).documents[doc.id].totalChunks, 3);
    await reopened.remove("project", doc.id, changed.version);
    assert.equal((await index.snapshot("project")).summary.totalChunks, 0);
    assert.equal((await index.snapshot("another")).summary.total, 0);
  } finally {
    await f.close();
  }
});

test("progress advances only after successful batches, preserves partial failure, and retries without re-embedding ready documents", async () => {
  const f = await fixture();
  const gates = [];
  let fail = true,
    calls = 0,
    goodCalls = 0;
  const good = await f.store.create("p", "已完成", "good");
  const doc = await f.store.create(
    "p",
    "长文档",
    Array.from({ length: 41 }, (_, i) => `# 章节 ${i}\nchunk ${i}`).join(
      "\n\n",
    ),
  );
  const index = new VectorIndex(
    f.root,
    f.store,
    {
      listEmbeddings: async () => [model],
      embed: async (_model, texts) => {
        if (texts[0] === "good") {
          goodCalls++;
          return [[1, 0]];
        }
        const batch = ++calls;
        await new Promise((resolve) => gates.push(resolve));
        if (fail && batch === 2) throw Error("401 secret-token");
        return texts.map(() => [1, 0]);
      },
    },
    () => {},
  );
  try {
    await index.configure("p", model.id);
    await until(() => gates.length === 1);
    let state = await index.snapshot("p");
    assert.equal(state.documents[doc.id].totalChunks, 41);
    assert.equal(state.documents[doc.id].completedChunks, 0);
    assert.equal(state.documents[doc.id].chunkCount, 0);
    gates.shift()();
    await until(() => calls === 2);
    state = await index.snapshot("p");
    assert.equal(state.documents[doc.id].completedChunks, 20);
    assert.equal(state.documents[doc.id].status, "indexing");
    assert.equal(state.documents[doc.id].chunkCount, 0);
    gates.shift()();
    await until(async () => (await index.snapshot("p")).status === "failed");
    state = await index.snapshot("p");
    assert.equal(state.documents[doc.id].completedChunks, 20);
    assert.equal(state.documents[good.id].status, "ready");
    assert.match(state.documents[doc.id].error, /认证/);
    assert(!JSON.stringify(state).includes("secret-token"));
    fail = false;
    await index.retryDocument("p", doc.id);
    for (let batch = 3; batch <= 5; batch++) {
      await until(() => calls === batch && gates.length);
      gates.shift()();
    }
    await until(async () => (await index.snapshot("p")).status === "ready");
    state = await index.snapshot("p");
    assert.equal(state.documents[doc.id].chunkCount, 41);
    assert.equal(state.summary.chunkCount, 42);
    assert.equal(state.summary.completedChunks, state.summary.totalChunks);
    assert.equal(state.summary.counts.ready, 2);
    assert.equal(goodCalls, 1);
    await index.schedule("p");
  } finally {
    for (const release of gates) release();
    await f.close();
  }
});

test("empty content and unavailable models are distinct from a usable vector index", async () => {
  const f = await fixture();
  let available = true,
    calls = 0;
  const doc = await f.store.create("p", "空文档", "");
  const index = new VectorIndex(
    f.root,
    f.store,
    {
      listEmbeddings: async () => (available ? [model] : []),
      embed: async () => {
        calls++;
        return [];
      },
    },
    () => {},
  );
  try {
    await index.configure("p", model.id);
    await index.schedule("p");
    let state = await index.snapshot("p");
    assert.equal(state.documents[doc.id].status, "empty");
    assert.equal(state.summary.counts.ready, 0);
    assert.equal(state.summary.totalChunks, 0);
    assert.equal(calls, 0);
    available = false;
    state = await index.snapshot("p");
    assert.equal(state.modelAvailable, false);
    await index.configure("p", "");
    assert.equal(
      (await index.snapshot("p")).documents[doc.id].status,
      "disabled",
    );
  } finally {
    await f.close();
  }
});

test("editing during an in-flight batch discards obsolete progress and vectors", async () => {
  const f = await fixture();
  const gates = [];
  let calls = 0;
  const doc = await f.store.create("p", "文档", "old content");
  const index = new VectorIndex(
    f.root,
    f.store,
    {
      listEmbeddings: async () => [model],
      embed: async (_model, texts) => {
        calls++;
        await new Promise((resolve) => gates.push(resolve));
        return texts.map(() => [1, 0]);
      },
    },
    () => {},
  );
  try {
    await index.configure("p", model.id);
    await until(() => calls === 1);
    await f.store.save("p", doc.id, doc.version, doc.title, "new content");
    const processing = index.schedule("p");
    gates.shift()();
    await until(() => calls === 2);
    const state = await index.snapshot("p");
    assert.equal(state.documents[doc.id].completedChunks, 0);
    assert.equal(state.documents[doc.id].status, "indexing");
    gates.shift()();
    await processing;
    assert.equal((await index.snapshot("p")).documents[doc.id].status, "ready");
  } finally {
    for (const release of gates) release();
    await f.close();
  }
});

test("invalid vectors never advance progress or create a ready index", async () => {
  const f = await fixture();
  const doc = await f.store.create("p", "文档", "content");
  const index = new VectorIndex(
    f.root,
    f.store,
    {
      listEmbeddings: async () => [model],
      embed: async (_model, texts) => texts.map(() => [NaN, 0]),
    },
    () => {},
  );
  try {
    await index.configure("p", model.id);
    await index.schedule("p");
    const state = await index.snapshot("p");
    assert.equal(state.documents[doc.id].status, "failed");
    assert.equal(state.documents[doc.id].completedChunks, 0);
    assert.equal(state.summary.counts.ready, 0);
    assert.match(state.documents[doc.id].error, /无效/);
  } finally {
    await f.close();
  }
});

test("a failed query preserves ready document indexes and falls back to keyword search", async () => {
  const f = await fixture();
  let fail = false;
  const doc = await f.store.create("p", "指南", "关键词风铃");
  const index = new VectorIndex(
    f.root,
    f.store,
    {
      listEmbeddings: async () => [model],
      embed: async (_model, texts) => {
        if (fail) throw Error("offline");
        return texts.map(() => [1, 0]);
      },
    },
    () => {},
  );
  try {
    await index.configure("p", model.id);
    await index.schedule("p");
    fail = true;
    assert(
      (await index.search("p", await f.store.list("p"), "风铃")).length > 0,
    );
    const state = await index.snapshot("p");
    assert.equal(state.status, "ready");
    assert.equal(state.documents[doc.id].status, "ready");
    assert.match(state.error, /关键词结果/);
  } finally {
    await f.close();
  }
});

test("a failed index write is never promoted to ready by the final library write", async () => {
  const f = await fixture();
  const doc = await f.store.create("p", "文档", "content");
  const index = new VectorIndex(
    f.root,
    f.store,
    {
      listEmbeddings: async () => [model],
      embed: async (_model, texts) => texts.map(() => [1, 0]),
    },
    () => {},
  );
  const persist = index.persist.bind(index);
  index.persist = async (project, state) => {
    if (state.documents[doc.id])
      throw Object.assign(Error("disk full"), { code: "ENOSPC" });
    return persist(project, state);
  };
  try {
    await index.configure("p", model.id);
    await index.schedule("p");
    const state = await index.snapshot("p");
    assert.equal(state.documents[doc.id].status, "failed");
    assert.equal(state.documents[doc.id].chunkCount, 0);
    assert.equal(state.documents[doc.id].completedChunks, 1);
    assert.match(state.documents[doc.id].error, /存储空间不足/);
  } finally {
    await f.close();
  }
});
