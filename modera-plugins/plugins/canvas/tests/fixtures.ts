import type { CanvasDocument, CanvasEdge, CanvasNode } from "../src/types";
export const node = (id: string, extra: Partial<CanvasNode> = {}): CanvasNode => ({ id, title: id, kind: "question", body: `Question ${id}`, answer: `Answer ${id}`, excluded: false, collapsed: false, roleId: "", position: { x: 0, y: 0 }, ...extra });
export const edge = (source: string, target: string, extra: Partial<CanvasEdge> = {}): CanvasEdge => ({ id: `${source}-${target}`, source, target, kind: "structure", depth: "node", order: 0, excluded: false, ...extra });
export const document = (extra: Partial<CanvasDocument> = {}): CanvasDocument => ({ id: "canvas", projectId: "project", title: "Study", revision: 0, updatedAt: 0, roleId: "reader", nodes: [], edges: [], runs: [], undo: [], redo: [], ...extra });
