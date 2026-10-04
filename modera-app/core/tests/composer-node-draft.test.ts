import { expect, test, vi } from "vitest";
import { composerDraftKey, composerNodeDraftKey, composerDraftRevision, discardProjectComposerDrafts, persistQueueDraft, readComposerDraft, removeComposerDraft, updateComposerDraft } from "../apps/desktop/src/renderer/src/app/composer-draft-store";

function storage() {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value), removeItem: (key: string) => data.delete(key), get length() { return data.size; }, key: (index: number) => [...data.keys()][index] ?? null });
  return data;
}
const scope = { contributionId: "canvas", workspaceKey: "one", messageId: "u1" };

test("node drafts isolate canvas and source without changing ordinary conversation drafts", () => {
  storage();
  try {
    const first = composerNodeDraftKey("nodes-isolate", "session", scope);
    const second = composerNodeDraftKey("nodes-isolate", "session", { ...scope, messageId: "u2" });
    const otherCanvas = composerNodeDraftKey("nodes-isolate", "session", { ...scope, workspaceKey: "two" });
    const ordinary = composerDraftKey("nodes-isolate", "session");
    const attachment = { id: "file", name: "notes.txt", mimeType: "text/plain", size: 1 };
    const reference = { providerId: "provider", resourceId: "source", title: "Reference" };
    updateComposerDraft(first, { input: "first", attachments: [attachment], references: [reference] });
    updateComposerDraft(second, { input: "second" });
    updateComposerDraft(ordinary, { input: "normal" });
    expect(readComposerDraft(first)).toEqual({ input: "first", attachments: [attachment], references: [reference] });
    expect(readComposerDraft(second).input).toBe("second");
    expect(readComposerDraft(ordinary).input).toBe("normal");
    expect(readComposerDraft(otherCanvas).input).toBe("");
    expect(composerNodeDraftKey("p", "s", { ...scope, workspaceKey: "a:b", messageId: "c" })).not.toBe(composerNodeDraftKey("p", "s", { ...scope, workspaceKey: "a", messageId: "b:c" }));
    const revision = composerDraftRevision(first);
    updateComposerDraft(first, { input: "late upload", attachments: [attachment] }, revision);
    expect(readComposerDraft(second).input).toBe("second");
  } finally { vi.unstubAllGlobals(); }
});

test("deleting a session removes cached and disk-only node drafts and rejects late restoration", () => {
  const data = storage();
  try {
    const first = composerNodeDraftKey("nodes-delete", "session", scope);
    const diskOnly = composerNodeDraftKey("nodes-delete", "session", { ...scope, messageId: "u2" });
    const other = composerNodeDraftKey("nodes-delete", "other", scope);
    updateComposerDraft(first, { input: "first" });
    data.set(diskOnly, JSON.stringify({ input: "disk", attachments: [] }));
    updateComposerDraft(other, { input: "keep" });
    removeComposerDraft("nodes-delete", "session");
    expect(data.has(first)).toBe(false); expect(data.has(diskOnly)).toBe(false);
    expect(updateComposerDraft(first, { input: "late" })).toBe(false);
    expect(updateComposerDraft(composerNodeDraftKey("nodes-delete", "session", { ...scope, messageId: "never-read" }), { input: "late" })).toBe(false);
    expect(readComposerDraft(first).input).toBe("");
    expect(readComposerDraft(other).input).toBe("keep");
  } finally { vi.unstubAllGlobals(); }
});

test("project deletion and queue restore use the same scoped draft boundary", () => {
  storage();
  try {
    const key = composerNodeDraftKey("nodes-project", "s", scope);
    updateComposerDraft(key, { input: "existing" });
    persistQueueDraft("nodes-project", "s", [{ id: "q", role: "user", content: "queued", createdAt: "now" }], scope);
    expect(readComposerDraft(key).input).toBe("queued\n\nexisting");
    expect(readComposerDraft(composerDraftKey("nodes-project", "s")).input).toBe("");
    discardProjectComposerDrafts("nodes-project");
    expect(readComposerDraft(key).input).toBe("");
    expect(updateComposerDraft(key, { input: "late" })).toBe(false);
    expect(() => persistQueueDraft("nodes-project", "s", [], scope)).toThrow("Conversation unavailable");
  } finally { vi.unstubAllGlobals(); }
});
