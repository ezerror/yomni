import type { NativeCanvas, NativeDisplayState } from "./types";

const snapshot = (canvas: NativeCanvas): NativeDisplayState => structuredClone({ positions: canvas.positions, collapsedNodeIds: canvas.collapsedNodeIds ?? [], references: canvas.references ?? [] });
export function updateNativeDisplay(canvas: NativeCanvas, next: Partial<NativeDisplayState>): void {
  const previous = snapshot(canvas), value = { ...previous, ...structuredClone(next) };
  if (JSON.stringify(previous) === JSON.stringify(value)) return;
  canvas.undoDisplay = [...(canvas.undoDisplay ?? []), previous].slice(-20);
  canvas.redoDisplay = [];
  Object.assign(canvas, value, { updatedAt: Date.now() });
}
export function restoreNativeDisplay(canvas: NativeCanvas, direction: "undo" | "redo"): void {
  const source = direction === "undo" ? canvas.undoDisplay : canvas.redoDisplay;
  if (!source?.length) return;
  const previous = snapshot(canvas), next = source.pop()!;
  if (direction === "undo") canvas.redoDisplay = [...(canvas.redoDisplay ?? []), previous].slice(-20);
  else canvas.undoDisplay = [...(canvas.undoDisplay ?? []), previous].slice(-20);
  Object.assign(canvas, structuredClone(next), { updatedAt: Date.now() });
}
