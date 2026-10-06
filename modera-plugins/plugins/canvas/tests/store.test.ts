import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { CanvasStore } from "../src/store";
import { document, node } from "./fixtures";
import { createNativeCanvas } from "../src/native-canvases";
import { restoreNativeDisplay, updateNativeDisplay } from "../src/native-display-history";
import type { CanvasState } from "../src/types";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "modera-canvas-store-")), path = join(root, "canvas.json");
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return { path, store: new CanvasStore(path) };
}

test("display undo and redo remain available after reloading canvas storage", async () => {
  const h = await fixture(); await h.store.initialize();
  await h.store.update(state => {
    const canvas = createNativeCanvas(state, "p");
    canvas.sessionIds = ["native"];
    updateNativeDisplay(canvas, { positions: [{ id: "native:user", x: 100, y: 200 }] });
    updateNativeDisplay(canvas, { collapsedNodeIds: ["native:user"] });
    restoreNativeDisplay(canvas, "undo");
  });
  const restored = new CanvasStore(h.path); await restored.initialize();
  await restored.update(state => restoreNativeDisplay(state.nativeCanvases![0]!, "redo"));
  let canvas = (await restored.read()).nativeCanvases![0]!;
  expect(canvas.collapsedNodeIds).toEqual(["native:user"]);
  expect(canvas.positions).toEqual([{ id: "native:user", x: 100, y: 200 }]);
  await restored.update(state => {
    restoreNativeDisplay(state.nativeCanvases![0]!, "undo");
    restoreNativeDisplay(state.nativeCanvases![0]!, "undo");
  });
  canvas = (await restored.read()).nativeCanvases![0]!;
  expect(canvas.positions).toEqual([]);
  expect(canvas.sessionIds).toEqual(["native"]);
});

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

test("independent canvases persist and corrupt active bindings fail without rewriting", async () => {
  const h = await fixture(); await h.store.initialize();
  await h.store.update(state => { createNativeCanvas(state, "p", "One"); createNativeCanvas(state, "p", "Two"); });
  const restored = new CanvasStore(h.path); await restored.initialize();
  expect((await restored.read()).nativeCanvases?.map(canvas => canvas.title)).toEqual(["One", "Two"]);
  const saved: CanvasState = await restored.read();
  saved.activeCanvases![0]!.projectId = "other";
  const encoded = JSON.stringify(saved); await writeFile(h.path, encoded);
  await expect(new CanvasStore(h.path).initialize()).rejects.toThrow("binding");
  expect(await readFile(h.path, "utf8")).toBe(encoded);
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

test("retired draft identities cannot be restored as active sendable nodes", async () => {
  const h = await fixture(); await h.store.initialize();
  await h.store.update(state => { createNativeCanvas(state, "p"); });
  const original = await h.store.read();
  const id = "22222222-2222-4222-8222-222222222222";
  for (const kind of ["cancelled", "submitted"] as const) {
    const saved = structuredClone(original), canvas = saved.nativeCanvases![0]!;
    canvas.drafts = [{ id, revision: 0, x: 10, y: 20, sources: [] }];
    if (kind === "cancelled") canvas.cancelledDraftIds = [id];
    else canvas.draftReceipts = [{ draftId: id, sessionId: "native", messageId: "user", sources: [] }];
    const encoded = JSON.stringify(saved); await writeFile(h.path, encoded);
    await expect(new CanvasStore(h.path).initialize()).rejects.toThrow("draft cannot remain active");
    expect(await readFile(h.path, "utf8")).toBe(encoded);
  }
});
