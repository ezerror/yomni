import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { CanvasStore } from "../src/store";
import { document, node } from "./fixtures";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "modera-canvas-store-")), path = join(root, "canvas.json");
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return { path, store: new CanvasStore(path) };
}

test("corrupt graph history, execution records and duplicate documents fail closed without rewriting the file", async () => {
  const h = await fixture();
  for (const documents of [
    [document({ undo: [{ nodes: [node("a")], edges: [{ id: "bad", source: "a", target: "missing", kind: "structure", depth: "node", order: 0, excluded: false }] }] })],
    [{ ...document(), runs: [{ id: "unvalidated", state: "running", target: { projectId: "other" } }] }],
    [document(), document()],
  ]) {
    const content = JSON.stringify({ version: 1, documents }); await writeFile(h.path, content);
    await expect(h.store.initialize()).rejects.toThrow();
    expect(await readFile(h.path, "utf8")).toBe(content);
  }
});

test("serialized mutations persist independent snapshots and failed writes never commit partial state", async () => {
  const h = await fixture(); await h.store.initialize();
  await h.store.update(state => { state.documents.push(document()); });
  const first = h.store.update(state => { state.documents[0]!.nodes.push(node("a")); });
  const second = h.store.update(state => { state.documents[0]!.nodes.push(node("b")); });
  await first; await second;
  const before = await readFile(h.path, "utf8");
  await expect(h.store.update(state => { state.documents[0]!.title = "not committed"; throw new Error("Fixture failure"); })).rejects.toThrow("Fixture failure");
  expect(await readFile(h.path, "utf8")).toBe(before);
  const copy = await h.store.read(); copy.documents[0]!.nodes[0]!.body = "local mutation";
  const reloaded = new CanvasStore(h.path); await reloaded.initialize();
  expect((await reloaded.read()).documents[0]!.nodes.map(node => node.body)).toEqual(["Question a", "Question b"]);
});
