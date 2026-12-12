import { expect, it, vi } from "vitest";
import {
  moveNewComposerDraft,
  removeComposerDraft,
  restoreFailedDraft,
  persistQueueDraft,
  readComposerDraft,
  updateComposerDraft,
  composerSkillMarker,
} from "./draft-fixture";

it("retains a mention without text and restores failed sends without replacing a new selection", () => {
  const values = new Map<string, string>();
  const key = "yomni.composer.draft.v1:mention:new";
  const turnAgent = { name: "Atlas", reference: { source: "example.roles", id: "atlas" } };
  vi.stubGlobal("localStorage", {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => values.set(name, value),
    removeItem: (name: string) => values.delete(name),
  });
  try {
    updateComposerDraft(key, { turnAgent });
    expect(JSON.parse(values.get(key)!).turnAgent).toEqual(turnAgent);
    updateComposerDraft(key, { turnAgent: undefined });
    expect(values.has(key)).toBe(false);
    const failed = { input: "go", attachments: [], turnAgent };
    expect(restoreFailedDraft(readComposerDraft(key), failed).turnAgent).toEqual(turnAgent);
    const newer = { ...turnAgent, reference: { ...turnAgent.reference, id: "another" } };
    expect(restoreFailedDraft({ ...failed, turnAgent: newer }, failed).turnAgent).toEqual(newer);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps a selected skill as structured draft content and restores it after a failed send", () => {
  const values = new Map<string, string>();
  const key = "yomni.composer.draft.v1:skill-chip:new";
  const skill = { id: "yomni.find-skills", name: "find-skills" };
  vi.stubGlobal("localStorage", {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => values.set(name, value),
    removeItem: (name: string) => values.delete(name),
  });
  try {
    updateComposerDraft(key, {
      input: `before ${composerSkillMarker} after`,
      skill,
    });
    expect(readComposerDraft(key).input).toBe(
      `before ${composerSkillMarker} after`,
    );
    expect(JSON.parse(values.get(key)!).skill).toEqual(skill);
    updateComposerDraft(key, { input: "", skill: undefined });
    expect(values.has(key)).toBe(false);
    expect(
      restoreFailedDraft(readComposerDraft(key), {
        input: "request",
        attachments: [],
        skill,
      }).skill,
    ).toEqual(skill);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("moves follow-up input to the accepted conversation and removes it on deletion", () => {
  const values = new Map<string, string>();
  const source = "yomni.composer.draft.v1:project-migration:new";
  const target = "yomni.composer.draft.v1:project-migration:session";
  const draft = { input: "typed during first send", attachments: [] };
  values.set(source, JSON.stringify(draft));
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  try {
    moveNewComposerDraft("project-migration", "session");
    expect(JSON.parse(values.get(target)!)).toEqual({
      ...draft,
      references: [],
    });
    expect(values.has(source)).toBe(false);
    removeComposerDraft("project-migration", "session");
    expect(values.has(target)).toBe(false);
    moveNewComposerDraft("project-migration", "session");
    expect(values.has(target)).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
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
  const key = "yomni.composer.draft.v1:queue-transfer:session";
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
  const messages = ["first", "second"].map((content) => ({
    id: content,
    content,
    role: "user" as const,
    createdAt: "now",
  }));
  try {
    expect(() =>
      persistQueueDraft("queue-transfer", "session", messages),
    ).toThrow("storage full");
    expect(JSON.parse(stored).input).toBe("existing");
    fail = false;
    persistQueueDraft("queue-transfer", "session", messages);
    expect(JSON.parse(stored).input).toBe("first\n\nsecond\n\nexisting");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("persists complete large queue input and deduplicates shared files without an attachment quota", () => {
  const setItem = vi.fn();
  const file = (id: string) => ({
    id,
    name: `${id}.txt`,
    size: 1,
    mimeType: "text/plain",
  });
  vi.stubGlobal("localStorage", {
    getItem: () =>
      JSON.stringify({ input: "existing", attachments: [file("shared")] }),
    setItem,
  });
  try {
    const message = {
      id: "m",
      role: "user" as const,
      content: "",
      createdAt: "now",
    };
    persistQueueDraft("queue-limit", "session", [
      {
        ...message,
        content: "x".repeat(1_000_001),
        attachments: [
          ...Array.from({ length: 64 }, (_, i) => file(String(i))),
          file("shared"),
          file("new"),
        ],
      },
    ]);
    expect(
      JSON.parse(setItem.mock.calls[0]![1]).attachments.map(
        (item: { id: string }) => item.id,
      ),
    ).toEqual([
      ...Array.from({ length: 64 }, (_, i) => String(i)),
      "shared",
      "new",
    ]);
    expect(JSON.parse(setItem.mock.calls[0]![1]).input.length).toBeGreaterThan(
      1_000_001,
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

it("restores every persisted reference and attachment", () => {
  const references = Array.from({ length: 64 }, (_, index) => ({
    providerId: "fixture.inputs",
    resourceId: String(index),
    title: `Reference ${index}`,
  }));
  const attachments = Array.from({ length: 12 }, (_, index) => ({
    id: String(index),
    name: `file-${index}.txt`,
    size: 1,
    mimeType: "text/plain",
  }));
  vi.stubGlobal("localStorage", {
    getItem: () =>
      JSON.stringify({ input: "x".repeat(100_001), references, attachments }),
  });
  try {
    const draft = readComposerDraft(
      "yomni.composer.draft.v1:many-restored:session",
    );
    expect(draft.references).toEqual(references);
    expect(draft.attachments).toEqual(attachments);
    expect(draft.input).toHaveLength(100_001);
  } finally {
    vi.unstubAllGlobals();
  }
});
