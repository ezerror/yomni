import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { KnowledgeStore } from "../src/store.ts";
import { OriginalStore } from "../src/originals.ts";

test("chunked originals remain project scoped and survive restart with source metadata", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-knowledge-original-"));
  try {
    const documents = new KnowledgeStore(root);
    const originals = new OriginalStore(root, documents);
    const bytes = Buffer.from("a binary source\u0000with contents");
    const token = await originals.begin("one", "source.pdf", "application/pdf", bytes.length);
    await originals.append("one", token, 0, bytes.subarray(0, 8).toString("base64"));
    await assert.rejects(() => originals.append("two", token, 8, bytes.subarray(8).toString("base64")), /失效/);
    await assert.rejects(() => originals.append("one", token, 0, bytes.subarray(8).toString("base64")), /中断/);
    await originals.append("one", token, 8, bytes.subarray(8).toString("base64"));
    const document = await originals.finish("one", token, "source", "# 第 1 页\n内容", [{ label: "第 1 页", line: 1 }]);
    assert.equal(document.original.sha256, createHash("sha256").update(bytes).digest("hex"));
    const copied = await originals.copy("one", "shared", document.id);
    assert.notEqual(copied.id, document.id);
    assert.deepEqual(copied.sourceSections, document.sourceSections);
    assert.deepEqual(Buffer.from((await originals.read("shared", copied.id, 0)).data, "base64"), bytes);
    await documents.save("shared", copied.id, copied.version, "Shared copy", "已修改的副本");
    assert.equal((await documents.get("one", document.id)).content, "# 第 1 页\n内容");
    const reopened = new KnowledgeStore(root);
    const other = new OriginalStore(root, reopened);
    assert.deepEqual((await reopened.get("one", document.id)).sourceSections, [{ label: "第 1 页", line: 1 }]);
    assert.deepEqual(Buffer.from((await other.read("one", document.id, 0)).data, "base64"), bytes);
    await assert.rejects(() => other.read("two", document.id, 0), /不可用/);
    const saved = await reopened.save("one", document.id, 1, "source", "已修改");
    assert.equal(saved.sourceSections, undefined);
    assert.equal(saved.original.filename, "source.pdf");
    await reopened.remove("one", document.id, saved.version);
    await other.remove("one", document.id);
    await assert.rejects(() => other.read("one", document.id, 0), /不可用/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("incomplete or malformed transfers do not create documents", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-knowledge-transfer-"));
  try {
    const documents = new KnowledgeStore(root);
    const originals = new OriginalStore(root, documents);
    const token = await originals.begin("p", "a.txt", "text/plain", 5);
    await assert.rejects(() => originals.begin("p", "b.txt", "text/plain", 5), /已有文件正在导入/);
    await assert.rejects(() => originals.append("p", token, 0, "!!!"), /中断/);
    await originals.append("p", token, 0, Buffer.from("abc").toString("base64"));
    await assert.rejects(() => originals.finish("p", token, "a", "body", []), /无法导入/);
    assert.deepEqual(await documents.list("p"), []);
    await originals.cancel("p", token);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("processing locks an upload and closing releases it after processing ends", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-knowledge-processing-"));
  try {
    const originals = new OriginalStore(root, new KnowledgeStore(root));
    const token = await originals.begin("p", "scan.png", "image/png", 3);
    await originals.append("p", token, 0, Buffer.from("abc").toString("base64"));
    let release, started;
    const entered = new Promise((resolve) => { started = resolve; });
    const processing = originals.process("p", token, async () => {
      started();
      await new Promise((resolve) => { release = resolve; });
    });
    await entered;
    await assert.rejects(() => originals.cancel("p", token), /仍在上传/);
    await originals.close();
    release();
    await processing;
    await assert.rejects(() => originals.cancel("p", token), /失效/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
