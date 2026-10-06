import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { createNativeCanvas } from "../src/native-canvases";
import { createNativeDraft, editNativeDraft, cancelNativeDraft, nativeDraftsSchema, syncNativeDraftMentions } from "../src/native-drafts";
import type { CanvasState } from "../src/types";

function fixture() {
  const state: CanvasState = { version: 1, documents: [] };
  const canvas = createNativeCanvas(state, "p");
  canvas.sessionIds = ["one", "two"];
  const available = new Set(["one:u1", "two:u2", "standalone:file"]);
  const input = { canvasId: canvas.id, draftId: randomUUID(), x: 420, y: 500, sources: [{ source: "one:u1", depth: "full" as const, excluded: false }] };
  return { canvas, input, available };
}
test("drafts reserve exact positions and multiple sources without creating native sessions or prompts", () => {
  const f = fixture(), before = [...f.canvas.sessionIds];
  const draft = createNativeDraft(f.canvas, f.input, f.available);
  expect(createNativeDraft(f.canvas, f.input, f.available)).toBe(draft);
  expect(f.canvas.drafts).toHaveLength(1);
  editNativeDraft(f.canvas, { canvasId: f.canvas.id, draftId: draft.id, revision: 0, sources: [...draft.sources, { source: "two:u2", depth: "node", excluded: false }, { source: "standalone:file", depth: "full", excluded: true }] }, f.available);
  expect(draft).toMatchObject({ x: 420, y: 500, revision: 1 });
  expect(draft.sources).toHaveLength(3);
  expect(f.canvas.sessionIds).toEqual(before);
  expect(Object.keys(draft).sort()).toEqual(["id", "revision", "sources", "x", "y"]);
});
test("stale edits and cancellation cannot replace another node's latest graph", () => {
  const f = fixture(), draft = createNativeDraft(f.canvas, f.input, f.available);
  editNativeDraft(f.canvas, { canvasId: f.canvas.id, draftId: draft.id, revision: 0, x: 550 }, f.available);
  expect(() => editNativeDraft(f.canvas, { canvasId: f.canvas.id, draftId: draft.id, revision: 0, x: 600 }, f.available)).toThrow("Draft changed");
  expect(() => cancelNativeDraft(f.canvas, { canvasId: f.canvas.id, draftId: draft.id, revision: 0 })).toThrow("Draft changed");
  expect(draft.x).toBe(550);
  cancelNativeDraft(f.canvas, { canvasId: f.canvas.id, draftId: draft.id, revision: 1 });
  cancelNativeDraft(f.canvas, { canvasId: f.canvas.id, draftId: draft.id, revision: 1 });
  expect(f.canvas.drafts).toEqual([]);
  expect(() => createNativeDraft(f.canvas, f.input, f.available)).toThrow("cancelled");
});
test("source membership, duplicate edges, archived canvases and identity reuse are rejected", () => {
  const f = fixture();
  expect(() => createNativeDraft(f.canvas, { ...f.input, sources: [{ source: "other:u1", depth: "node", excluded: false }] }, f.available)).toThrow("unavailable");
  expect(() => createNativeDraft(f.canvas, { ...f.input, sources: [...f.input.sources, ...f.input.sources] }, f.available)).toThrow();
  createNativeDraft(f.canvas, f.input, f.available);
  expect(() => createNativeDraft(f.canvas, { ...f.input, x: 900 }, f.available)).toThrow("already in use");
  f.canvas.archived = true;
  expect(() => createNativeDraft(f.canvas, { ...f.input, draftId: randomUUID() }, f.available)).toThrow("Canvas not found");
});
test("schema rejects private prompt/model authority, invalid coordinates and repeated identities", () => {
  const f = fixture();
  expect(() => createNativeDraft(f.canvas, { ...f.input, x: Number.NaN }, f.available)).toThrow();
  expect(() => createNativeDraft(f.canvas, { ...f.input, prompt: "execute" } as never, f.available)).toThrow();
  expect(() => createNativeDraft(f.canvas, { ...f.input, sessionId: "fake" } as never, f.available)).toThrow();
  const draft = createNativeDraft(f.canvas, f.input, f.available);
  expect(nativeDraftsSchema.safeParse([draft, draft]).success).toBe(false);
  expect(() => editNativeDraft(f.canvas, { canvasId: "other", draftId: draft.id, revision: 0, x: 1 }, f.available)).toThrow("canvas changed");
});

test("mention removal preserves manual roots and persists introduction ownership across reload", () => {
  const f = fixture(), draft = createNativeDraft(f.canvas, f.input, f.available);
  const mentions = ["one:u1", "two:u2"].map(source => ({ source, providerId: "modera.canvas.nodes", resourceId: source, revision: "a".repeat(64) }));
  syncNativeDraftMentions(f.canvas, { canvasId: f.canvas.id, draftId: draft.id, revision: 0, mentions });
  expect(draft.mentions?.map(value => [value.source, value.introduced])).toEqual([["one:u1", false], ["two:u2", true]]);
  const reloaded = nativeDraftsSchema.parse(JSON.parse(JSON.stringify(f.canvas.drafts)));
  f.canvas.drafts = reloaded;
  syncNativeDraftMentions(f.canvas, { canvasId: f.canvas.id, draftId: draft.id, revision: 1, mentions: [] });
  expect(f.canvas.drafts[0]).toMatchObject({ revision: 2, sources: f.input.sources, mentions: [] });
  syncNativeDraftMentions(f.canvas, { canvasId: f.canvas.id, draftId: draft.id, revision: 2, mentions: [] });
  expect(f.canvas.drafts[0]?.revision).toBe(2);
});

test("mention scope edits remain graph-authoritative while stale sync and invalid origins cannot mutate", () => {
  const f = fixture(), draft = createNativeDraft(f.canvas, f.input, f.available);
  const mention = { source: "two:u2", providerId: "modera.canvas.nodes", resourceId: "two:u2", revision: "b".repeat(64) };
  syncNativeDraftMentions(f.canvas, { canvasId: f.canvas.id, draftId: draft.id, revision: 0, mentions: [mention] });
  editNativeDraft(f.canvas, { canvasId: f.canvas.id, draftId: draft.id, revision: 1, sources: draft.sources.map(value => ({ ...value, depth: "node", excluded: true })) }, f.available);
  syncNativeDraftMentions(f.canvas, { canvasId: f.canvas.id, draftId: draft.id, revision: 2, mentions: [mention] });
  expect(draft.revision).toBe(2);
  expect(draft.sources.every(value => value.depth === "node" && value.excluded)).toBe(true);
  const before = structuredClone(draft);
  expect(() => syncNativeDraftMentions(f.canvas, { canvasId: f.canvas.id, draftId: draft.id, revision: 1, mentions: [] })).toThrow("Draft changed");
  expect(() => syncNativeDraftMentions(f.canvas, { canvasId: f.canvas.id, draftId: draft.id, revision: 2, mentions: [{ ...mention, revision: "invalid" }] })).toThrow();
  expect(draft).toEqual(before);
  expect(nativeDraftsSchema.safeParse([{ ...draft, mentions: [{ ...mention, source: "missing", introduced: true }] }]).success).toBe(false);
  editNativeDraft(f.canvas, { canvasId: f.canvas.id, draftId: draft.id, revision: 2, sources: f.input.sources }, f.available);
  expect(draft.mentions).toEqual([]);
});
