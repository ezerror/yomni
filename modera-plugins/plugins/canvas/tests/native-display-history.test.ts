import { expect, test } from "vitest";
import { createNativeCanvas } from "../src/native-canvases";
import { restoreNativeDisplay, updateNativeDisplay } from "../src/native-display-history";
import type { CanvasState } from "../src/types";
test("display undo is bounded, isolated and does not rewind native conversations or references", () => {
  const state: CanvasState = { version: 1, documents: [] };
  const a = createNativeCanvas(state, "project"), b = createNativeCanvas(state, "project");
  a.sessionIds = ["native-session"];
  a.references = [{ source: "one", target: "two", depth: "node", excluded: false }];
  updateNativeDisplay(a, { positions: [{ id: "node", x: 10, y: 20 }] });
  updateNativeDisplay(a, { collapsedNodeIds: ["node"] });
  restoreNativeDisplay(a, "undo");
  expect(a.collapsedNodeIds).toEqual([]);
  expect(a.positions[0]?.x).toBe(10);
  restoreNativeDisplay(a, "undo"); expect(a.positions).toEqual([]);
  restoreNativeDisplay(a, "redo"); expect(a.positions[0]?.x).toBe(10);
  expect(a.sessionIds).toEqual(["native-session"]); expect(a.references).toHaveLength(1);
  expect(b.undoDisplay).toBeUndefined(); expect(b.positions).toEqual([]);
  updateNativeDisplay(a, { positions: [{ id: "node", x: 30, y: 20 }] }); expect(a.redoDisplay).toEqual([]);
  const depth = a.undoDisplay!.length; updateNativeDisplay(a, { positions: a.positions }); expect(a.undoDisplay).toHaveLength(depth);
  for (let x = 40; x < 70; x++) updateNativeDisplay(a, { positions: [{ id: "node", x, y: 20 }] });
  expect(a.undoDisplay).toHaveLength(20);
});

test("reference edits share chronological undo with layout and preserve native execution membership", () => {
  const state: CanvasState = { version: 1, documents: [] };
  const canvas = createNativeCanvas(state, "project");
  canvas.sessionIds = ["real-session"];
  const edge = { source: "a", target: "b", depth: "node" as const, excluded: false };
  updateNativeDisplay(canvas, { references: [edge] });
  updateNativeDisplay(canvas, { references: [{ ...edge, depth: "full", excluded: true }] });
  updateNativeDisplay(canvas, { positions: [{ id: "a", x: 10, y: 20 }] });
  restoreNativeDisplay(canvas, "undo");
  expect(canvas.positions).toEqual([]);
  expect(canvas.references).toEqual([{ ...edge, depth: "full", excluded: true }]);
  restoreNativeDisplay(canvas, "undo"); expect(canvas.references).toEqual([edge]);
  restoreNativeDisplay(canvas, "undo"); expect(canvas.references).toEqual([]);
  restoreNativeDisplay(canvas, "redo"); expect(canvas.references).toEqual([edge]);
  expect(canvas.sessionIds).toEqual(["real-session"]);
  updateNativeDisplay(canvas, { references: [] });
  expect(canvas.redoDisplay).toEqual([]);
  restoreNativeDisplay(canvas, "undo"); expect(canvas.references).toEqual([edge]);
});

test("legacy layout history without references preserves current references when restored", () => {
  const state: CanvasState = { version: 1, documents: [] };
  const canvas = createNativeCanvas(state, "project");
  canvas.references = [{ source: "a", target: "b", depth: "full", excluded: true }];
  canvas.undoDisplay = [{ positions: [], collapsedNodeIds: [] }];
  const original = structuredClone(canvas.references);
  restoreNativeDisplay(canvas, "undo");
  expect(canvas.references).toEqual(original);
  restoreNativeDisplay(canvas, "redo");
  expect(canvas.references).toEqual(original);
});
