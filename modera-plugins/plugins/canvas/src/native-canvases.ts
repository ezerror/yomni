import { randomUUID } from "node:crypto";
import type { CanvasState, NativeCanvas } from "./types";

export function createNativeCanvas(state: CanvasState, projectId: string, title = "Untitled", now = Date.now()): NativeCanvas {
  const canvases = state.nativeCanvases ??= [];
  if (canvases.length >= 1000) throw new Error("Maximum canvases reached");
  const name = title.trim();
  if (!name || name.length > 200 || /[\r\n]/.test(name)) throw new Error("Invalid canvas title");
  const canvas: NativeCanvas = { id: randomUUID(), projectId, title: name, createdAt: now, updatedAt: now, archived: false, sessionIds: [], positions: [] };
  canvases.push(canvas);
  selectNativeCanvas(state, projectId, canvas.id);
  return canvas;
}

export function selectNativeCanvas(state: CanvasState, projectId: string, canvasId: string): NativeCanvas {
  const canvas = state.nativeCanvases?.find(item => item.id === canvasId && item.projectId === projectId);
  if (!canvas) throw new Error("Canvas not found in this project");
  canvas.archived = false;
  const active = state.activeCanvases ??= [];
  const entry = active.find(item => item.projectId === projectId);
  if (entry) entry.canvasId = canvasId;
  else active.push({ projectId, canvasId });
  return canvas;
}

export function ensureNativeCanvas(state: CanvasState, projectId: string): NativeCanvas {
  const activeId = state.activeCanvases?.find(item => item.projectId === projectId)?.canvasId;
  const existing = state.nativeCanvases?.find(item => item.id === activeId && item.projectId === projectId && !item.archived);
  if (existing) return existing;
  const available = state.nativeCanvases?.filter(item => item.projectId === projectId && !item.archived).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (available) return selectNativeCanvas(state, projectId, available.id);
  const canvas = createNativeCanvas(state, projectId, "My Canvas");
  const legacy = state.projectMaps?.find(item => item.projectId === projectId);
  if (legacy) {
    canvas.sessionIds = [...legacy.sessionIds];
    canvas.positions = structuredClone(legacy.positions);
    canvas.collapsedNodeIds = [...(legacy.collapsedNodeIds ?? [])];
    state.projectMaps = state.projectMaps?.filter(item => item.projectId !== projectId);
  }
  return canvas;
}

function ownedCanvas(state: CanvasState, projectId: string, canvasId: string): NativeCanvas {
  const canvas = state.nativeCanvases?.find(item => item.id === canvasId && item.projectId === projectId);
  if (!canvas) throw new Error("Canvas not found in this project");
  return canvas;
}

export function renameNativeCanvas(state: CanvasState, projectId: string, canvasId: string, title: string): void {
  const canvas = ownedCanvas(state, projectId, canvasId);
  const name = title.trim();
  if (!name || name.length > 200 || /[\r\n]/.test(name)) throw new Error("Invalid canvas title");
  canvas.title = name;
  canvas.updatedAt = Date.now();
}

export function archiveNativeCanvas(state: CanvasState, projectId: string, canvasId: string, archived: boolean): void {
  const canvas = ownedCanvas(state, projectId, canvasId);
  canvas.archived = archived;
  if (archived && state.activeCanvases?.some(item => item.projectId === projectId && item.canvasId === canvasId)) {
    state.activeCanvases = state.activeCanvases.filter(item => item.projectId !== projectId);
    ensureNativeCanvas(state, projectId);
  }
}

export function deleteNativeCanvas(state: CanvasState, projectId: string, canvasId: string): void {
  ownedCanvas(state, projectId, canvasId);
  state.nativeCanvases = state.nativeCanvases!.filter(item => item.id !== canvasId);
  if (state.activeCanvases?.some(item => item.projectId === projectId && item.canvasId === canvasId)) {
    state.activeCanvases = state.activeCanvases.filter(item => item.projectId !== projectId);
    ensureNativeCanvas(state, projectId);
  }
}
