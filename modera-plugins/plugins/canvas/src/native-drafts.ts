import { z } from "zod";
import type { NativeCanvas, NativeDraftNode, NativeDraftMention } from "./types";
import { draftSourcesSchema } from "./native-draft-sources";
import { nativeContextCaptureSchema } from "./native-context-capture";
export { draftSourcesSchema } from "./native-draft-sources";

const coordinate = z.number().finite().min(-100000).max(100000);
const draftRevisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const draftMentionsSchema = z.array(z.object({ source: z.string().min(1).max(400), providerId: z.enum(["modera.canvas.nodes", "modera.canvas.materials"]), resourceId: z.string().min(1).max(2000), revision: z.string().regex(/^[0-9a-f]{64}$/), introduced: z.boolean() }).strict()).max(16)
  .refine(values => new Set(values.map(value => value.source)).size === values.length, "Duplicate mention source");
export const nativeDraftSchema = z.object({ id: z.string().uuid(), x: coordinate, y: coordinate, revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), sources: draftSourcesSchema, mentions: draftMentionsSchema.optional() }).strict()
  .refine(draft => !draft.mentions?.some(mention => !draft.sources.some(source => source.source === mention.source)), "Mention source missing from graph");
export const nativeDraftsSchema = z.array(nativeDraftSchema).max(100)
  .refine(drafts => new Set(drafts.map(draft => draft.id)).size === drafts.length, "Duplicate draft identity");
export const cancelledDraftsSchema = z.array(z.string().uuid()).max(2000)
  .refine(ids => new Set(ids).size === ids.length, "Duplicate cancelled draft identity");
const scope = { canvasId: z.string().min(1).max(200), draftId: z.string().uuid() };
export const createDraftSchema = z.object({ ...scope, x: coordinate, y: coordinate, sources: draftSourcesSchema }).strict();
export const patchDraftSchema = z.object({ ...scope, revision: draftRevisionSchema, x: coordinate.optional(), y: coordinate.optional(), sources: draftSourcesSchema.optional() }).strict()
  .refine(input => input.x !== undefined || input.y !== undefined || input.sources !== undefined, "Draft edit required");
export const cancelDraftSchema = z.object({ ...scope, revision: draftRevisionSchema }).strict();
export const commitDraftSchema = z.object({ ...scope, revision: draftRevisionSchema, sessionId: z.string().min(1).max(200), messageId: z.string().min(1).max(200) }).strict();
export const draftReceiptsSchema = z.array(commitDraftSchema.omit({ canvasId: true, revision: true }).extend({ sources: draftSourcesSchema, context: nativeContextCaptureSchema.optional() })).max(2000)
  .refine(receipts => new Set(receipts.map(item => item.draftId)).size === receipts.length, "Duplicate draft receipt");

function validateSources(sources: NativeDraftNode["sources"], available: ReadonlySet<string>, previous: NativeDraftNode["sources"] = []) {
  for (const source of sources) {
    // Keep excluded historical identities editable without accepting new unavailable sources.
    if (!available.has(source.source) && !(source.excluded && previous.some(item => item.source === source.source))) {
      throw new Error("Draft source unavailable in this canvas");
    }
  }
}
function editable(canvas: NativeCanvas) {
  if (canvas.archived) throw new Error("Canvas not found in this project");
}
export function createNativeDraft(canvas: NativeCanvas, input: z.infer<typeof createDraftSchema>, available: ReadonlySet<string>): NativeDraftNode {
  editable(canvas);
  const value = createDraftSchema.parse(input);
  if (canvas.id !== value.canvasId) throw new Error("Draft canvas changed");
  if (canvas.cancelledDraftIds?.includes(value.draftId)) throw new Error("Draft was cancelled");
  if (canvas.draftReceipts?.some(item => item.draftId === value.draftId)) throw new Error("Draft already submitted");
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
  if (value.sources) validateSources(value.sources, available, draft.sources);
  if (value.x !== undefined) draft.x = value.x;
  if (value.y !== undefined) draft.y = value.y;
  if (value.sources) {
    draft.sources = value.sources;
    if (draft.mentions) draft.mentions = draft.mentions.filter(mention => value.sources!.some(source => source.source === mention.source));
  }
  draft.revision++;
  return draft;
}

/** Replace only mention-owned roots; existing manual scope/exclusion remains authoritative. */
export function syncNativeDraftMentions(canvas: NativeCanvas, input: { canvasId: string; draftId: string; revision: number; mentions: Omit<NativeDraftMention, "introduced">[] }): NativeDraftNode {
  editable(canvas);
  const draft = canvas.drafts?.find(item => item.id === input.draftId);
  if (canvas.id !== input.canvasId || !draft || draft.revision !== input.revision) throw new Error("Draft changed; refresh and retry");
  const previous = draft.mentions ?? [];
  const mentions = draftMentionsSchema.parse(input.mentions.map(mention => ({ ...mention, introduced: previous.find(item => item.source === mention.source)?.introduced ?? !draft.sources.some(item => item.source === mention.source) })));
  const retained = new Set(mentions.map(mention => mention.source));
  const removed = new Set(previous.filter(mention => mention.introduced && !retained.has(mention.source)).map(mention => mention.source));
  const sources = draft.sources.filter(source => !removed.has(source.source));
  for (const mention of mentions) if (!sources.some(source => source.source === mention.source)) sources.push({ source: mention.source, depth: "full", excluded: false });
  const validated = draftSourcesSchema.parse(sources);
  if (JSON.stringify(validated) === JSON.stringify(draft.sources) && JSON.stringify(mentions) === JSON.stringify(previous)) return draft;
  editNativeDraft(canvas, { canvasId: input.canvasId, draftId: input.draftId, revision: input.revision, sources: validated }, new Set(validated.map(source => source.source)));
  draft.mentions = mentions;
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
  canvas.contextCaptures = (canvas.contextCaptures ?? []).filter(item => item.draftId !== value.draftId);
}

/** Receipts have already been checked against native history; no guessing the next user turn. */
export function commitNativeDraft(canvas: NativeCanvas, input: z.infer<typeof commitDraftSchema>): void {
  editable(canvas);
  const value = commitDraftSchema.parse(input);
  if (canvas.id !== value.canvasId) throw new Error("Draft canvas changed");
  const receipt = canvas.draftReceipts?.find(item => item.draftId === value.draftId);
  if (receipt) {
    if (receipt.sessionId !== value.sessionId || receipt.messageId !== value.messageId) throw new Error("Draft receipt conflicts with native identity");
    return;
  }
  const draft = canvas.drafts?.find(item => item.id === value.draftId);
  if (!draft || draft.revision !== value.revision) throw new Error("Draft changed; review the started conversation without resending");
  if ((canvas.draftReceipts?.length ?? 0) >= 2000 || (!canvas.sessionIds.includes(value.sessionId) && canvas.sessionIds.length >= 100)) throw new Error("Draft receipt budget exceeded");
  const target = `${value.sessionId}:${value.messageId}`;
  const references = [...(canvas.references ?? []), ...draft.sources.filter(source => !source.source.startsWith("standalone:")).map(source => ({ ...source, target }))];
  if (references.length > 2000 || (canvas.positions.length >= 1000 && !canvas.positions.some(item => item.id === target))) throw new Error("Draft graph budget exceeded");
  if (!canvas.sessionIds.includes(value.sessionId)) canvas.sessionIds.push(value.sessionId);
  canvas.positions = [...canvas.positions.filter(item => item.id !== target), { id: target, x: draft.x, y: draft.y }];
  canvas.references = references;
  (canvas.draftReceipts ??= []).push({ draftId: draft.id, sessionId: value.sessionId, messageId: value.messageId, sources: structuredClone(draft.sources) });
  canvas.drafts = canvas.drafts!.filter(item => item !== draft);
}
