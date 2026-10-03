import { expect, test } from "vitest";
import { archiveNativeCanvas, createNativeCanvas, deleteNativeCanvas, ensureNativeCanvas, renameNativeCanvas, selectNativeCanvas } from "../src/native-canvases";
import type { CanvasState } from "../src/types";

test("legacy project graph migrates once without losing sessions, positions or collapsed nodes", () => {
  const state: CanvasState = { version: 1, documents: [], projectMaps: [{ projectId: "p", sessionIds: ["s"], positions: [{ id: "s:m", x: 10, y: 20 }], collapsedNodeIds: ["s:m"] }] };
  const canvas = ensureNativeCanvas(state, "p");
  expect(canvas.sessionIds).toEqual(["s"]);
  expect(canvas.positions).toEqual([{ id: "s:m", x: 10, y: 20 }]);
  expect(canvas.collapsedNodeIds).toEqual(["s:m"]);
  expect(ensureNativeCanvas(state, "p").id).toBe(canvas.id);
  expect(state.projectMaps).toEqual([]);
});

test("archiving preserves graph and activates another canvas; reopening restores it", () => {
  const state: CanvasState = { version: 1, documents: [] };
  const first = ensureNativeCanvas(state, "p"); first.sessionIds.push("s");
  archiveNativeCanvas(state, "p", first.id, true);
  expect(first.archived).toBe(true);
  expect(ensureNativeCanvas(state, "p").id).not.toBe(first.id);
  expect(selectNativeCanvas(state, "p", first.id).sessionIds).toEqual(["s"]);
  expect(first.archived).toBe(false);
});

test("rename and delete are project scoped; removing the last canvas leaves an empty replacement", () => {
  const state: CanvasState = { version: 1, documents: [] };
  const canvas = ensureNativeCanvas(state, "p"); canvas.sessionIds.push("native-session");
  expect(() => renameNativeCanvas(state, "other", canvas.id, "Changed")).toThrow();
  expect(() => deleteNativeCanvas(state, "other", canvas.id)).toThrow();
  expect(() => renameNativeCanvas(state, "p", canvas.id, "\n")).toThrow();
  renameNativeCanvas(state, "p", canvas.id, " Research ");
  expect(canvas.title).toBe("Research");
  deleteNativeCanvas(state, "p", canvas.id);
  const next = ensureNativeCanvas(state, "p");
  expect(next.id).not.toBe(canvas.id);
  expect(next.sessionIds).toEqual([]);
  expect(state.nativeCanvases).toHaveLength(1);
});

test("new canvases are independent and selection cannot cross project boundaries", () => {
  const state: CanvasState = { version: 1, documents: [] };
  const first = ensureNativeCanvas(state, "p"); first.sessionIds.push("s");
  const second = createNativeCanvas(state, "p", "Another topic");
  expect(ensureNativeCanvas(state, "p").id).toBe(second.id);
  expect(second.sessionIds).toEqual([]);
  expect(() => selectNativeCanvas(state, "other", first.id)).toThrow("this project");
  expect(selectNativeCanvas(state, "p", first.id).sessionIds).toEqual(["s"]);
});
