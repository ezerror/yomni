import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { CanvasDocument, CanvasState } from "./types";
import { graphSchema, selectionSchema, validateGraph } from "./graph";
import { nativeDraftsSchema, cancelledDraftsSchema, draftReceiptsSchema } from "./native-drafts";
import { nativeContextCapturesSchema } from "./native-context-capture";

const identity = z.string().min(1).max(200);
export const materialSourceSchema = z.object({ attachmentId: z.string().uuid(), sessionId: identity, messageId: identity, revision: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const sourceKind = z.enum(["conversation", "reference", "material"]);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const targetSchema = z.object({ projectId: identity, sessionId: identity, selection: selectionSchema, authorizationProjectId: identity.optional() }).strict();
const executionSchema = z.object({
  id: identity, nodeId: identity, graphHash: digest,
  input: z.object({ version: z.literal(1), revision: identity, sources: z.array(z.object({ id: identity, title: identity, text: z.string().max(40000), kind: sourceKind }).strict()).max(200) }).strict(),
  prompt: z.string().max(100000), roleId: identity, roleName: identity,
  target: targetSchema.optional(), runId: identity.optional(), state: z.enum(["starting", "running", "completed", "failed", "cancelled", "interrupted"]),
  text: z.string().max(100000), error: z.string().max(4000).optional(), waitingForInput: z.boolean().optional(), truncated: z.boolean().optional(),
  context: z.object({ version: z.literal(1), revision: identity, hash: digest, sources: z.array(z.object({ id: identity, title: identity, kind: sourceKind, hash: digest }).strict()).max(200) }).strict().optional(),
  sequence: z.number().int().nonnegative().optional(), tools: z.array(z.object({ id: identity, name: identity, title: z.string().max(2000) }).strict()),
  startedAt: z.number().finite().nonnegative(), finishedAt: z.number().finite().nonnegative().optional(),
}).strict();
const documentSchema = graphSchema.extend({
  id: identity, projectId: identity, title: identity.refine(value => !/[\r\n]/.test(value)), revision: z.number().int().nonnegative(), updatedAt: z.number().finite().nonnegative(),
  roleId: identity, selection: selectionSchema.optional(), undo: z.array(graphSchema).max(20), redo: z.array(graphSchema).max(20), runs: z.array(executionSchema),
}).strict();
const nativeLayoutSchema = z.object({ projectId: identity, sessionId: identity, positions: z.array(z.object({ id: identity, x: z.number().finite().min(-100000).max(100000), y: z.number().finite().min(-100000).max(100000) }).strict()).max(1000) }).strict();
const projectMapSchema = z.object({ projectId: identity, sessionIds: z.array(identity).max(100), positions: z.array(z.object({ id: z.string().min(1).max(400), x: z.number().finite().min(-100000).max(100000), y: z.number().finite().min(-100000).max(100000) }).strict()).max(1000), collapsedNodeIds: z.array(z.string().min(1).max(400)).max(1000).optional() }).strict();
const nativeCanvasSchema = projectMapSchema.extend({ id: identity, title: identity.refine(value => !/[\r\n]/.test(value)), createdAt: z.number().finite().nonnegative(), updatedAt: z.number().finite().nonnegative(), archived: z.boolean(), drafts: nativeDraftsSchema.optional(), contextCaptures: nativeContextCapturesSchema.optional(), draftReceipts: draftReceiptsSchema.optional(), cancelledDraftIds: cancelledDraftsSchema.optional(), references: z.array(z.object({ source: z.string().min(1).max(400), target: z.string().min(1).max(400), depth: z.enum(["node", "full"]), excluded: z.boolean() }).strict()).max(2000).optional(), pendingContinuation: z.object({ source: z.string().min(1).max(400), x: z.number().finite().min(-100000).max(100000), y: z.number().finite().min(-100000).max(100000), knownNodeIds: z.array(z.string().min(1).max(400)).max(1000) }).strict().optional() }).strict();
const viewportSchema = z.object({ x: z.number().finite().min(-1000000).max(1000000), y: z.number().finite().min(-1000000).max(1000000), zoom: z.number().finite().min(0.2).max(2) }).strict();
const displayHistorySchema = z.array(projectMapSchema.pick({ positions: true }).extend({ collapsedNodeIds: z.array(z.string().min(1).max(400)).max(1000), references: nativeCanvasSchema.shape.references }).strict()).max(20);
const summarySchema = z.discriminatedUnion("state", [z.object({ state: z.literal("queued") }).strict(), z.object({ state: z.literal("claimed") }).strict(), z.object({ state: z.literal("started"), sessionId: identity, messageId: identity }).strict(), z.object({ state: z.literal("attention"), error: z.string().min(1).max(2000), source: materialSourceSchema.optional() }).strict()]);
const materialSchema = z.object({ attachmentId: z.string().uuid(), x: z.number().finite().min(-100000).max(100000), y: z.number().finite().min(-100000).max(100000), summary: summarySchema.optional() }).strict();
const roleStartupSchema = z.object({ canvasId: identity, projectId: identity, startup: z.object({ id: identity, roleId: identity, roleName: identity, state: z.enum(["preparing", "prepared", "started", "attention"]), createdAt: z.number().finite().nonnegative(), target: targetSchema.optional(), runId: identity.optional(), messageId: identity.optional(), error: z.string().max(2000).optional() }).strict() }).strict();
const stateSchema = z.object({ version: z.literal(1), documents: z.array(documentSchema).max(100), roleStartups: z.array(roleStartupSchema).max(1000).optional(), nativeLayouts: z.array(nativeLayoutSchema).max(1000).optional(), projectMaps: z.array(projectMapSchema).max(100).optional(), nativeCanvases: z.array(nativeCanvasSchema.extend({ autoSummarize: z.boolean().optional(), materials: z.array(materialSchema).max(1000).optional(), materialSources: z.array(materialSourceSchema).max(2000).optional(), viewport: viewportSchema.optional(), undoDisplay: displayHistorySchema.optional(), redoDisplay: displayHistorySchema.optional() })).max(1000).optional(), activeCanvases: z.array(z.object({ projectId: identity, canvasId: identity }).strict()).max(100).optional() }).strict();

export class CanvasStore {
  private state: CanvasState = { version: 1, documents: [] };
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly path: string) {}
  async initialize() {
    await mkdir(dirname(this.path), { recursive: true });
    try {
      const text = await readFile(this.path, "utf8");
      if (text.length > 50000000) throw new Error("Canvas storage exceeds budget");
      const saved = stateSchema.extend({ nodeSummaries: z.array(z.object({ projectId: identity, sessionId: identity, messageId: identity, revision: digest, summary: z.object({ topic: z.string().max(80), takeaway: z.string().max(1000), brief: z.string().max(16000), abstract: z.string().max(16000), kind: z.enum(["generated", "extractive"]) }).strict() }).strict()).max(2000).optional() }).parse(JSON.parse(text));
      const canvases = saved.nativeCanvases ?? [];
      if (new Set(canvases.map(canvas => canvas.id)).size !== canvases.length) throw new Error("Duplicate canvas identity");
      if (canvases.some(canvas => new Set(canvas.materials?.map(item => item.attachmentId)).size !== (canvas.materials?.length ?? 0))) throw new Error("Duplicate material identity");
      if (canvases.some(canvas => canvas.drafts?.some(draft => canvas.cancelledDraftIds?.includes(draft.id)))) throw new Error("Cancelled draft cannot remain active");
      if (canvases.some(canvas => canvas.drafts?.some(draft => canvas.draftReceipts?.some(receipt => receipt.draftId === draft.id)))) throw new Error("Submitted draft cannot remain active");
      const active = saved.activeCanvases ?? [];
      if (new Set(active.map(entry => entry.projectId)).size !== active.length || active.some(entry => !canvases.some(canvas => canvas.id === entry.canvasId && canvas.projectId === entry.projectId && !canvas.archived))) throw new Error("Invalid active canvas binding");
      const ids = new Set<string>();
      for (const document of saved.documents) {
        if (ids.has(document.id) || new Set(document.runs.map(run => run.id)).size !== document.runs.length || document.runs.filter(run => ["starting", "running"].includes(run.state)).length > 1) throw new Error("Invalid canvas storage");
        validateGraph({ nodes: document.nodes, edges: document.edges });
        for (const graph of [...document.undo, ...document.redo]) validateGraph(graph);
        ids.add(document.id);
      }
      this.state = saved;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  async read(): Promise<CanvasState> { await this.queue; return structuredClone(this.state); }
  update<T>(change: (state: CanvasState) => T): Promise<T> {
    const operation = this.queue.then(async () => {
      const next = structuredClone(this.state), result = change(next), encoded = JSON.stringify(next);
      if (encoded.length > 50000000) throw new Error("Canvas storage exceeds budget");
      const temporary = `${this.path}.${randomUUID()}.tmp`;
      try { await writeFile(temporary, encoded, "utf8"); await rename(temporary, this.path); }
      catch (error) { await rm(temporary, { force: true }).catch(() => {}); throw error; }
      this.state = next; return structuredClone(result);
    });
    this.queue = operation.catch(() => {}); return operation;
  }
}

export function documentById(state: CanvasState, projectId: string, id: unknown, revision?: unknown): CanvasDocument {
  const document = state.documents.find(item => item.id === id && item.projectId === projectId);
  if (!document) throw new Error("Canvas not found in this project");
  if (revision !== undefined && document.revision !== revision) throw new Error("Canvas changed; refresh and retry");
  return document;
}
