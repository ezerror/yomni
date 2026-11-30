import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bankId, HindsightEngine } from "../src/engine.ts";
import { Store } from "../src/store.ts";
import { MemoryTransfer } from "../src/transfer.ts";

const signal = new AbortController().signal;
const project = "target";
const scope = "target:session";
const fact = (id, text, patch = {}) => ({
  id,
  text,
  document: `doc-${id}`,
  date: "2026-10-26T00:00:00.000Z",
  type: "world",
  entities: ["Fixture"],
  ...patch,
});
const facts = [
  fact("f1", "Fact to copy"),
  fact("f2", "Other fact"),
  fact("o", "Observation", { type: "observation" }),
];

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "yomni-memory-transfer-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, "memory.json"),
    JSON.stringify({ version: 1, config: {}, sources: {} }),
  );
  const store = new Store(root);
  await store.load();
  const repository = new Map([
    ["source", [...facts]],
    [project, []],
  ]);
  const requests = [];
  const operations = new Map();
  let listProjects = () => [
    { id: "source", name: "Project A" },
    { id: project, name: "Project B" },
  ];
  const backend = {
    backendId: "connect-once",
    async list(id) {
      return {
        rows: structuredClone(repository.get(id)),
        total: repository.get(id).length,
      };
    },
    async fact(id, unit) {
      return structuredClone(repository.get(id).find(({ id }) => id === unit));
    },
    async transferDocument(id, document) {
      const rows = repository
        .get(id)
        .filter((item) => item.document === document);
      return rows.length ? structuredClone(rows) : undefined;
    },
    async matchingFacts(id, text) {
      return structuredClone(
        repository.get(id).filter((row) => row.text === text),
      );
    },
    async operation(_id, operation) {
      return operations.get(operation);
    },
    async importFact(source, target, doc, row) {
      requests.push({ source, target, doc, row });
      repository
        .get(target)
        .push({ ...row, id: "new-" + row.id, document: doc });
      operations.set(doc, "completed");
      return doc;
    },
  };
  const start = (persisted = store) =>
    new MemoryTransfer(
      persisted,
      () => backend,
      async () => listProjects(),
      () => true,
    );
  const browse = async (service) => {
    await service.open(scope, project, signal);
    await service.browse(scope, project, "source", project, 0, signal);
  };
  const preview = async (service, ids) => {
    await service.preview(scope, project, ids, signal);
    return service.view(scope).preview;
  };
  return {
    root,
    start,
    browse,
    preview,
    requests,
    repository,
    backend,
    operations,
    replaceProjects: (read) => {
      listProjects = read;
    },
  };
}

test("preview is read-only, detects duplicates and changed copies, and copies selected facts once", async (t) => {
  const f = await fixture(t);
  const transfer = f.start();
  f.repository.get(project).push(fact("duplicate", facts[1].text));
  await f.browse(transfer);
  assert.deepEqual(
    transfer.view(scope).rows.map(({ id }) => id),
    ["f1", "f2"],
  );
  const preview = await f.preview(transfer, ["f1", "f2", "o"]);
  assert.deepEqual(
    preview.rows.map(({ status }) => status),
    ["ready", "duplicate", "unavailable"],
  );
  assert.equal(f.requests.length, 0);
  await transfer.commit(scope, project, "not-confirmed", signal);
  assert.equal(f.requests.length, 0);
  await transfer.commit(scope, project, preview.id, signal);
  await transfer.commit(scope, project, preview.id, signal);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].row.id, "f1");
  assert.deepEqual(f.repository.get("source"), facts);
  f.repository.get(project)[1].text = "Edited in target";
  assert.equal((await f.preview(transfer, ["f1"])).rows[0].status, "conflict");
  assert.equal(f.repository.get(project)[1].text, "Edited in target");
});

test("revalidates project registration and previously approved fact text before writing", async (t) => {
  const f = await fixture(t);
  const transfer = f.start();
  await f.browse(transfer);
  const preview = await f.preview(transfer, ["f1"]);
  f.replaceProjects(() => [
    { id: "different", name: "Project A" },
    { id: project, name: "Project B" },
  ]);
  await transfer.commit(scope, project, preview.id, signal);
  assert.equal(transfer.view(scope).error, "projects");
  assert.equal(f.requests.length, 0);
  f.replaceProjects(() => [
    { id: "source", name: "Project A" },
    { id: project, name: "Project B" },
  ]);
  f.repository.get("source")[0] = fact("f1", "Edited since review");
  await transfer.commit(scope, project, preview.id, signal);
  assert.equal(preview.rows[0].status, "unavailable");
  assert.equal(f.requests.length, 0);
  f.replaceProjects(() => {
    throw new Error("Denied");
  });
  await transfer.open("denied", project, signal);
  assert.equal(transfer.view("denied").error, "projects");
});

test("reconciles a lost response from the destination and retries only unfinished work after restart", async (t) => {
  const f = await fixture(t);
  const transfer = f.start();
  const accept = f.backend.importFact.bind(f.backend);
  f.backend.importFact = async (...args) => {
    if (args[3].id === "f1") await accept(...args);
    throw new Error("Lost transport or failed to submit");
  };
  await f.browse(transfer);
  const first = await f.preview(transfer, ["f1", "f2"]);
  await transfer.commit(scope, project, first.id, signal);
  assert.deepEqual(
    first.rows.map(({ status }) => status),
    ["failed", "failed"],
  );
  const reopened = new Store(f.root);
  await reopened.load();
  assert.equal(Object.keys(reopened.transfers).length, 2);
  f.backend.importFact = accept;
  const next = f.start(reopened);
  await f.browse(next);
  const result = await f.preview(next, ["f1", "f2"]);
  assert.deepEqual(
    result.rows.map(({ status }) => status),
    ["copied", "ready"],
  );
  await next.commit(scope, project, result.id, signal);
  assert.deepEqual(
    result.rows.map(({ status }) => status),
    ["copied", "copied"],
  );
  assert.deepEqual(
    f.requests.map(({ row }) => row.id),
    ["f1", "f2"],
  );
  assert.deepEqual(f.repository.get("source"), facts);
});

test("a known pending import is checked on repeat without sending another write", async (t) => {
  const f = await fixture(t);
  const transfer = f.start();
  f.backend.importFact = async (...args) => {
    f.requests.push(args);
    f.operations.set("work-id", "pending");
    return "work-id";
  };
  await f.browse(transfer);
  const preview = await f.preview(transfer, ["f1"]);
  await transfer.commit(scope, project, preview.id, signal);
  await transfer.commit(scope, project, preview.id, signal);
  assert.equal(preview.rows[0].status, "pending");
  assert.equal(f.requests.length, 1);
});

test("locked SDK sends only the selected fact in a merge-skip archive to the target bank", async (t) => {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({
      url: new URL(req.url, "http://fixture"),
      method: req.method,
      body: Buffer.concat(chunks),
    });
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({ operation_id: "fixture-operation", status: "pending" }),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const engine = new HindsightEngine(
    `http://127.0.0.1:${server.address().port}`,
  );
  assert.equal(
    await engine.importFact(
      "source",
      project,
      "copy-fixture",
      facts[0],
      signal,
    ),
    "fixture-operation",
  );
  const payload = requests.at(-1);
  assert.equal(payload.method, "POST");
  assert.equal(
    payload.url.pathname,
    `/v1/default/banks/${bankId(project)}/transfer/import`,
  );
  assert.equal(payload.url.searchParams.get("mode"), "merge");
  assert.equal(payload.url.searchParams.get("document_conflict"), "skip");
  const { body } = payload;
  const files = new Map();
  let cursor = body.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  for (; cursor >= 0 && body.readUInt32LE(cursor) === 0x04034b50; ) {
    const size = body.readUInt32LE(cursor + 18);
    const nameSize = body.readUInt16LE(cursor + 26);
    const name = body.subarray(cursor + 30, cursor + 30 + nameSize).toString();
    const start = cursor + 30 + nameSize + body.readUInt16LE(cursor + 28);
    files.set(name, JSON.parse(body.toString("utf8", start, start + size)));
    cursor = start + size;
  }
  assert.deepEqual(
    [...files.keys()],
    ["manifest.json", "documents/copy-fixture.json"],
  );
  assert.equal(files.get("manifest.json").source_bank_id, bankId("source"));
  const doc = files.get("documents/copy-fixture.json");
  assert.equal(doc.original_text, facts[0].text);
  assert.deepEqual(doc.facts, [
    {
      text: facts[0].text,
      fact_type: "world",
      chunk_index: 0,
      mentioned_at: facts[0].date,
      entities: facts[0].entities,
      observation_scopes: "shared",
    },
  ]);
});
