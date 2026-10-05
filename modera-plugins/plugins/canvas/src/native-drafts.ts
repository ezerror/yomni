import { z } from "zod";
import type { NativeCanvas, NativeDraftNode } from "./types";

const coordinate = z.number().finite().min(-100000).max(100000);
export const draftSourcesSchema = z.array(z.object({ source: z.string().min(1).max(400), depth: z.enum(["node", "full"]), excluded: z.boolean() }).strict()).max(16)
  .refine(sources => new Set(sources.map(source => source.source)).size === sources.length, "Duplicate draft source");
export const nativeDraftSchema = z.object({ id: z.string().uuid(), x: coordinate, y: coordinate, revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), sources: draftSourcesSchema }).strict();
export const nativeDraftsSchema = z.array(nativeDraftSchema).max(100)
  .refine(drafts => new Set(drafts.map(draft => draft.id)).size === drafts.length, "Duplicate draft identity");
export const cancelledDraftsSchema = z.array(z.string().uuid()).max(2000)
  .refine(ids => new Set(ids).size === ids.length, "Duplicate cancelled draft identity");
const scope = { canvasId: z.string().min(1).max(200), draftId: z.string().uuid() };
export const createDraftSchema = z.object({ ...scope, x: coordinate, y: coordinate, sources: draftSourcesSchema }).strict();
export const patchDraftSchema = z.object({ ...scope, revision: nativeDraftSchema.shape.revision, x: coordinate.optional(), y: coordinate.optional(), sources: draftSourcesSchema.optional() }).strict()
  .refine(input => input.x !== undefined || input.y !== undefined || input.sources !== undefined, "Draft edit required");
export const cancelDraftSchema = z.object({ ...scope, revision: nativeDraftSchema.shape.revision }).strict();

function validateSources(sources: NativeDraftNode["sources"], available: ReadonlySet<string>) {
  for (const source of sources) if (!available.has(source.source)) throw new Error("Draft source unavailable in this canvas");
}
function editable(canvas: NativeCanvas) {
  if (canvas.archived) throw new Error("Canvas not found in this project");
}
export function createNativeDraft(canvas: NativeCanvas, input: z.infer<typeof createDraftSchema>, available: ReadonlySet<string>): NativeDraftNode {
  editable(canvas);
  const value = createDraftSchema.parse(input);
  if (canvas.id !== value.canvasId) throw new Error("Draft canvas changed");
  if (canvas.cancelledDraftIds?.includes(value.draftId)) throw new Error("Draft was cancelled");
  validateSources(value.sources, available);
  const drafts = canvas.drafts ??= [];
  const existing = drafts.find(draft => draft.id === value.draftId);
  const proposed: NativeDraftNode = { id: value.draftId, x: value.x, y: value.y, revision: 0, sources: value.sources };
  if (existing) {
    if (JSON.stringify(existing) !== JSON.stringify(proposed)) throw new Error("Draft identity already in use");
    return existing;
  }
  if (drafts.length >= 100) throw new Error("Maximum canvas drafts reached");
  drafts.push(proposed);
  return proposed;
}
export function editNativeDraft(canvas: NativeCanvas, input: z.infer<typeof patchDraftSchema>, available: ReadonlySet<string>): NativeDraftNode {
  editable(canvas);
  const value = patchDraftSchema.parse(input);
  if (canvas.id !== value.canvasId) throw new Error("Draft canvas changed");
  const draft = canvas.drafts?.find(item => item.id === value.draftId);
  if (!draft || draft.revision !== value.revision) throw new Error("Draft changed; refresh and retry");
  if (draft.revision === Number.MAX_SAFE_INTEGER) throw new Error("Draft revision exceeds budget");
  if (value.sources) validateSources(value.sources, available);
  if (value.x !== undefined) draft.x = value.x;
  if (value.y !== undefined) draft.y = value.y;
  if (value.sources) draft.sources = value.sources;
  draft.revision++;
  return draft;
}
export function cancelNativeDraft(canvas: NativeCanvas, input: z.infer<typeof cancelDraftSchema>): void {
  editable(canvas);
  const value = cancelDraftSchema.parse(input);
  if (canvas.id !== value.canvasId) throw new Error("Draft canvas changed");
  if (canvas.cancelledDraftIds?.includes(value.draftId)) return;
  const draft = canvas.drafts?.find(item => item.id === value.draftId);
  if (!draft || draft.revision !== value.revision) throw new Error("Draft changed; refresh and retry");
  const cancelled = canvas.cancelledDraftIds ??= [];
  if (cancelled.length >= 2000) throw new Error("Cancelled draft identity budget exceeded");
  cancelled.push(value.draftId);
  canvas.drafts = canvas.drafts!.filter(item => item !== draft);
}
