import { expect, it, vi } from "vitest";
import { moveNewComposerDraft, removeComposerDraft, restoreFailedDraft, persistQueueDraft } from "../apps/desktop/src/renderer/src/features/chat/useComposerDraft";

it("moves follow-up input to the accepted conversation and removes it on deletion", () => {
  const values = new Map<string, string>();
  const source = "modera.composer.draft.v1:project-migration:new";
  const target = "modera.composer.draft.v1:project-migration:session";
  const draft = { input: "typed during first send", attachments: [] };
  values.set(source, JSON.stringify(draft));
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  try {
    moveNewComposerDraft("project-migration", "session");
    expect(JSON.parse(values.get(target)!)).toEqual({ ...draft, references: [] });
    expect(values.has(source)).toBe(false);
    removeComposerDraft("project-migration", "session");
    expect(values.has(target)).toBe(false);
    moveNewComposerDraft("project-migration", "session");
    expect(values.has(target)).toBe(false);
  } finally { vi.unstubAllGlobals(); }
});

it("retains new input and both attachment sets when an earlier send fails", () => {
  const image = {
    id: "image",
    name: "screen.png",
    mimeType: "image/png",
    size: 120,
  };
  const text = {
    id: "text",
    name: "notes.md",
    mimeType: "text/markdown",
    size: 12,
  };
  expect(
    restoreFailedDraft(
      { input: "new correction", attachments: [image, text] },
      { input: "original request", attachments: [image] },
    ),
  ).toEqual({
    input: "original request\n\nnew correction",
    attachments: [image, text],
  });
});

it("restores an attachment-only failed send without adding an empty paragraph", () => {
  expect(
    restoreFailedDraft(
      { input: "new", attachments: [] },
      { input: "", attachments: [] },
    ).input,
  ).toBe("new");
});

it("persists queue messages in order without overwriting an existing draft", () => {
  const key = "modera.composer.draft.v1:queue-transfer:session";
  let stored = JSON.stringify({ input: "existing", attachments: [] });
  let fail = true;
  vi.stubGlobal("localStorage", {
    getItem: () => stored,
    setItem: (target: string, value: string) => {
      expect(target).toBe(key);
      if (fail) throw new Error("storage full");
      stored = value;
    },
  });
  const messages = ["first", "second"].map(content => ({ id: content, content, role: "user" as const, createdAt: "now" }));
  try {
    expect(() => persistQueueDraft("queue-transfer", "session", messages)).toThrow("storage full");
    expect(JSON.parse(stored).input).toBe("existing");
    fail = false;
    persistQueueDraft("queue-transfer", "session", messages);
    expect(JSON.parse(stored).input).toBe("first\n\nsecond\n\nexisting");
  } finally { vi.unstubAllGlobals(); }
});

it("rejects oversized attachment transfers before writing and deduplicates shared files", () => {
  const setItem = vi.fn();
  const file = (id: string) => ({ id, name: `${id}.txt`, size: 1, mimeType: "text/plain" });
  vi.stubGlobal("localStorage", { getItem: () => JSON.stringify({ input: "existing", attachments: [file("shared")] }), setItem });
  try {
    const message = { id: "m", role: "user" as const, content: "", createdAt: "now" };
    expect(() => persistQueueDraft("queue-limit", "session", [{ ...message, attachments: Array.from({ length: 8 }, (_, i) => file(String(i))) }])).toThrow("draft limits");
    expect(setItem).not.toHaveBeenCalled();
    persistQueueDraft("queue-limit", "session", [{ ...message, attachments: [file("shared"), file("new")] }]);
    expect(JSON.parse(setItem.mock.calls[0]![1]).attachments.map((item: { id: string }) => item.id)).toEqual(["shared", "new"]);
  } finally { vi.unstubAllGlobals(); }
});
