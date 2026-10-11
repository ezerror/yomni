import { expect, test, vi } from "vitest";
import {
  composerDraftKey,
  composerNodeDraftKey,
  composerScopedDraftKey,
  composerDraftRevision,
  discardProjectComposerDrafts,
  discardUnsentComposerDraft,
  persistQueueDraft,
  readComposerDraft,
  removeComposerDraft,
  resetNewComposerDraft,
  subscribeComposerDraft,
  updateComposerDraft,
} from "../apps/desktop/src/renderer/src/app/composer-draft-store";

function storage() {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
    get length() {
      return data.size;
    },
    key: (index: number) => [...data.keys()][index] ?? null,
  });
  return data;
}
const scope = {
  contributionId: "canvas",
  workspaceKey: "one",
  messageId: "u1",
};

test("unsent execution settings persist without text, isolate siblings and retain an explicit no-role choice", () => {
  const disk = storage();
  try {
    const scope = {
      contributionId: "canvas",
      workspaceKey: "settings",
      draftId: "first",
    };
    const key = composerScopedDraftKey("draft-settings", undefined, scope);
    const sibling = composerScopedDraftKey("draft-settings", undefined, {
      ...scope,
      draftId: "second",
    });
    const selection = {
      profileId: "profile",
      model: "model",
      reasoningEffort: "high" as const,
    };
    updateComposerDraft(key, { execution: { selection, roleId: "reviewer" } });
    updateComposerDraft(sibling, {
      execution: { selection: { ...selection, model: "other" } },
    });
    updateComposerDraft(key, { input: "question" });
    updateComposerDraft(key, { execution: { selection }, input: "" });
    expect(disk.has(key)).toBe(true);
    const restoredKey = composerScopedDraftKey("draft-settings", undefined, {
      ...scope,
      draftId: "disk-only",
    });
    disk.set(restoredKey, disk.get(key)!);
    expect(readComposerDraft(restoredKey).execution).toEqual({ selection });
    expect(readComposerDraft(sibling).execution?.selection.model).toBe("other");
    expect(
      readComposerDraft(
        composerScopedDraftKey("draft-settings", undefined, {
          ...scope,
          workspaceKey: "elsewhere",
        }),
      ).execution,
    ).toBeUndefined();
    expect(() =>
      updateComposerDraft(key, {
        execution: { selection, roleId: "invalid role" },
      }),
    ).toThrow();
    expect(readComposerDraft(key).execution).toEqual({ selection });
    discardUnsentComposerDraft("draft-settings", scope);
    expect(disk.has(key)).toBe(false);
    expect(readComposerDraft(sibling).execution).toBeDefined();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("authoritative workspace reconciliation retires removed inputs without clearing other canvases", async () => {
  const disk = storage();
  try {
    const store =
      await import("../apps/desktop/src/renderer/src/app/composer-draft-store");
    const binding = {
      contributionId: "canvas",
      workspaceKey: "one",
      draftId: "cancelled",
    };
    const removed = composerScopedDraftKey("reconcile", undefined, binding);
    const kept = composerScopedDraftKey("reconcile", undefined, {
      ...binding,
      draftId: "keep",
    });
    const elsewhere = composerScopedDraftKey("reconcile", undefined, {
      ...binding,
      workspaceKey: "two",
    });
    const diskOnly = composerScopedDraftKey("reconcile", undefined, {
      ...binding,
      draftId: "disk-only",
    });
    updateComposerDraft(removed, { input: "cancel" });
    updateComposerDraft(kept, { input: "keep" });
    updateComposerDraft(elsewhere, { input: "other" });
    disk.set(
      diskOnly,
      JSON.stringify({ input: "not mounted", attachments: [] }),
    );
    const revision = composerDraftRevision(removed);
    store.reconcileUnsentComposerDrafts("reconcile", binding, ["keep"]);
    expect(disk.has(removed)).toBe(false);
    expect(disk.has(diskOnly)).toBe(false);
    expect(
      updateComposerDraft(removed, { input: "late upload" }, revision),
    ).toBe(false);
    expect(readComposerDraft(kept).input).toBe("keep");
    expect(readComposerDraft(elsewhere).input).toBe("other");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("unsent nodes have independent host-owned input, attachments and references without fake sessions", () => {
  storage();
  try {
    const draft = {
      contributionId: "canvas",
      workspaceKey: "one",
      draftId: "first",
    };
    const first = composerScopedDraftKey("unsent", undefined, draft);
    const second = composerScopedDraftKey("unsent", undefined, {
      ...draft,
      draftId: "second",
    });
    const attachment = {
      id: "file",
      name: "evidence.txt",
      mimeType: "text/plain",
      size: 20,
    };
    const reference = {
      providerId: "provider",
      resourceId: "source",
      title: "Evidence",
    };
    updateComposerDraft(first, {
      input: "first",
      attachments: [attachment],
      references: [reference],
    });
    updateComposerDraft(second, { input: "second" });
    expect(readComposerDraft(first)).toEqual({
      input: "first",
      attachments: [attachment],
      references: [reference],
    });
    expect(
      readComposerDraft(
        composerScopedDraftKey("unsent", undefined, {
          ...draft,
          workspaceKey: "two",
        }),
      ).input,
    ).toBe("");
    expect(
      readComposerDraft(
        composerScopedDraftKey("other-project", undefined, draft),
      ).input,
    ).toBe("");
    expect(
      readComposerDraft(
        composerScopedDraftKey("unsent", undefined, {
          ...draft,
          contributionId: "other",
        }),
      ).input,
    ).toBe("");
    expect(
      readComposerDraft(
        composerScopedDraftKey("unsent", undefined, {
          contributionId: "canvas",
          workspaceKey: "one",
        }),
      ).input,
    ).toBe("");
    const revision = composerDraftRevision(first),
      changed = vi.fn();
    const unsubscribe = subscribeComposerDraft(first, changed);
    discardUnsentComposerDraft("unsent", draft);
    expect(changed).toHaveBeenCalledOnce();
    unsubscribe();
    expect(
      updateComposerDraft(first, { attachments: [attachment] }, revision),
    ).toBe(false);
    expect(updateComposerDraft(first, { input: "late restore" })).toBe(false);
    expect(readComposerDraft(first).input).toBe("");
    expect(readComposerDraft(second).input).toBe("second");
    discardProjectComposerDrafts("unsent");
    expect(updateComposerDraft(second, { input: "late" })).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("unsent identity cannot silently alias a session, a source message or encoded separators", () => {
  const draft = {
    contributionId: "canvas",
    workspaceKey: "one",
    draftId: "new",
  };
  expect(() => composerScopedDraftKey("p", "s", draft)).toThrow(
    "Unsent node draft",
  );
  expect(() =>
    composerScopedDraftKey("p", undefined, { ...draft, messageId: "u" }),
  ).toThrow("Unsent node draft");
  expect(() =>
    composerScopedDraftKey("p", undefined, { ...draft, draftId: "" }),
  ).toThrow("Unsent node draft");
  expect(
    composerScopedDraftKey("p", undefined, {
      ...draft,
      workspaceKey: "a:b",
      draftId: "c",
    }),
  ).not.toBe(
    composerScopedDraftKey("p", undefined, {
      ...draft,
      workspaceKey: "a",
      draftId: "b:c",
    }),
  );
});

test("unsent node contents survive a fresh store instance and cancellation removes only that node on disk", async () => {
  const disk = storage();
  try {
    const draft = {
      contributionId: "canvas",
      workspaceKey: "restart",
      draftId: "keep",
    };
    const key = composerScopedDraftKey("unsent-restart", undefined, draft);
    const other = composerScopedDraftKey("unsent-restart", undefined, {
      ...draft,
      draftId: "cancel",
    });
    const attachment = {
      id: "source-file",
      name: "notes.md",
      mimeType: "text/markdown",
      size: 30,
    };
    const reference = {
      providerId: "canvas.nodes",
      resourceId: "source",
      title: "Source",
      revision: "pinned",
    };
    const execution = {
      selection: {
        profileId: "fixture",
        model: "test",
        reasoningEffort: "high" as const,
      },
      roleId: "researcher",
    };
    updateComposerDraft(key, {
      input: "persist this question",
      attachments: [attachment],
      references: [reference],
      execution,
    });
    updateComposerDraft(other, { input: "cancel this question" });
    discardUnsentComposerDraft("unsent-restart", {
      ...draft,
      draftId: "cancel",
    });
    expect(disk.has(other)).toBe(false);
    vi.resetModules();
    const reopened =
      await import("../apps/desktop/src/renderer/src/app/composer-draft-store");
    expect(reopened.readComposerDraft(key)).toEqual({
      input: "persist this question",
      attachments: [attachment],
      references: [reference],
      execution,
    });
    expect(reopened.readComposerDraft(other).input).toBe("");
    expect(disk.has(key)).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("empty canvas drafts stay separate from other canvases and the ordinary home", () => {
  storage();
  try {
    const canvas = { contributionId: "canvas", workspaceKey: "one" };
    const first = composerScopedDraftKey("empty-canvas", undefined, canvas);
    const second = composerScopedDraftKey("empty-canvas", undefined, {
      ...canvas,
      workspaceKey: "two",
    });
    updateComposerDraft(first, { input: "first question" });
    expect(readComposerDraft(second).input).toBe("");
    expect(readComposerDraft(composerDraftKey("empty-canvas")).input).toBe("");
    updateComposerDraft(first, { input: "late completion" });
    expect(readComposerDraft(second).input).toBe("");
    const revision = composerDraftRevision(first);
    updateComposerDraft(second, { input: "keep other canvas" });
    resetNewComposerDraft("empty-canvas", canvas);
    expect(readComposerDraft(first).input).toBe("");
    expect(
      updateComposerDraft(first, { input: "stale upload" }, revision),
    ).toBe(false);
    expect(readComposerDraft(second).input).toBe("keep other canvas");
    expect(composerScopedDraftKey("empty-canvas", "s", scope)).toBe(
      composerNodeDraftKey("empty-canvas", "s", scope),
    );
    const sessionDraft = composerScopedDraftKey("empty-canvas", "s", canvas);
    updateComposerDraft(sessionDraft, { input: "before first turn" });
    removeComposerDraft("empty-canvas", "s");
    expect(updateComposerDraft(sessionDraft, { input: "late" })).toBe(false);
    expect(readComposerDraft(first).input).toBe("");
    discardProjectComposerDrafts("empty-canvas");
    expect(updateComposerDraft(first, { input: "late" })).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("node drafts isolate canvas and source without changing ordinary conversation drafts", () => {
  storage();
  try {
    const first = composerNodeDraftKey("nodes-isolate", "session", scope);
    const second = composerNodeDraftKey("nodes-isolate", "session", {
      ...scope,
      messageId: "u2",
    });
    const otherCanvas = composerNodeDraftKey("nodes-isolate", "session", {
      ...scope,
      workspaceKey: "two",
    });
    const ordinary = composerDraftKey("nodes-isolate", "session");
    const attachment = {
      id: "file",
      name: "notes.txt",
      mimeType: "text/plain",
      size: 1,
    };
    const reference = {
      providerId: "provider",
      resourceId: "source",
      title: "Reference",
    };
    updateComposerDraft(first, {
      input: "first",
      attachments: [attachment],
      references: [reference],
    });
    updateComposerDraft(second, { input: "second" });
    updateComposerDraft(ordinary, { input: "normal" });
    expect(readComposerDraft(first)).toEqual({
      input: "first",
      attachments: [attachment],
      references: [reference],
    });
    expect(readComposerDraft(second).input).toBe("second");
    expect(readComposerDraft(ordinary).input).toBe("normal");
    expect(readComposerDraft(otherCanvas).input).toBe("");
    expect(
      composerNodeDraftKey("p", "s", {
        ...scope,
        workspaceKey: "a:b",
        messageId: "c",
      }),
    ).not.toBe(
      composerNodeDraftKey("p", "s", {
        ...scope,
        workspaceKey: "a",
        messageId: "b:c",
      }),
    );
    const revision = composerDraftRevision(first);
    updateComposerDraft(
      first,
      { input: "late upload", attachments: [attachment] },
      revision,
    );
    expect(readComposerDraft(second).input).toBe("second");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("deleting a session removes cached and disk-only node drafts and rejects late restoration", () => {
  const data = storage();
  try {
    const first = composerNodeDraftKey("nodes-delete", "session", scope);
    const diskOnly = composerNodeDraftKey("nodes-delete", "session", {
      ...scope,
      messageId: "u2",
    });
    const other = composerNodeDraftKey("nodes-delete", "other", scope);
    updateComposerDraft(first, { input: "first" });
    data.set(diskOnly, JSON.stringify({ input: "disk", attachments: [] }));
    updateComposerDraft(other, { input: "keep" });
    removeComposerDraft("nodes-delete", "session");
    expect(data.has(first)).toBe(false);
    expect(data.has(diskOnly)).toBe(false);
    expect(updateComposerDraft(first, { input: "late" })).toBe(false);
    expect(
      updateComposerDraft(
        composerNodeDraftKey("nodes-delete", "session", {
          ...scope,
          messageId: "never-read",
        }),
        { input: "late" },
      ),
    ).toBe(false);
    expect(readComposerDraft(first).input).toBe("");
    expect(readComposerDraft(other).input).toBe("keep");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("project deletion and queue restore use the same scoped draft boundary", () => {
  storage();
  try {
    const key = composerNodeDraftKey("nodes-project", "s", scope);
    updateComposerDraft(key, { input: "existing" });
    persistQueueDraft(
      "nodes-project",
      "s",
      [{ id: "q", role: "user", content: "queued", createdAt: "now" }],
      scope,
    );
    expect(readComposerDraft(key).input).toBe("queued\n\nexisting");
    expect(
      readComposerDraft(composerDraftKey("nodes-project", "s")).input,
    ).toBe("");
    discardProjectComposerDrafts("nodes-project");
    expect(readComposerDraft(key).input).toBe("");
    expect(updateComposerDraft(key, { input: "late" })).toBe(false);
    expect(() => persistQueueDraft("nodes-project", "s", [], scope)).toThrow(
      "Conversation unavailable",
    );
  } finally {
    vi.unstubAllGlobals();
  }
});
