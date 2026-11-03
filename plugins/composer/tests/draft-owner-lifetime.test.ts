import { afterEach, expect, test, vi } from "vitest";
import { createComposerDraftStore } from "../ui/app/composer-draft-store";
import { composerDraftKey, getComposerDraftController, publishComposerDraftController } from "@anypal/plugin-sdk/composer-ui";

afterEach(() => vi.unstubAllGlobals());

function disk() {
  const values = new Map<string, string>();
  const storage: Storage = {
    get length() { return values.size; },
    key: index => [...values.keys()][index] ?? null,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: key => { values.delete(key); },
    clear: () => values.clear(),
  };
  vi.stubGlobal("localStorage", storage);
  return values;
}

test("the Composer owner retains one account controller across views, then restores its persisted draft", async () => {
  const values = disk();
  const key = composerDraftKey("project", "conversation");
  const first = createComposerDraftStore("account-one");
  const closeFirst = first.retain();
  const closeSecond = first.retain();
  publishComposerDraftController("account-one", first);
  first.updateComposerDraft(key, { input: "Unsent input", references: [{ providerId: "source", resourceId: "resource", title: "Reference" }] });
  const submit = vi.fn(async () => {});
  first.registerComposerSubmit("project", "conversation", submit);
  closeFirst();
  expect(first.signal.aborted).toBe(false);
  await first.requestComposerSubmit("project", "conversation");
  expect(submit).toHaveBeenCalledOnce();
  closeSecond();
  closeSecond();
  expect(first.signal.aborted).toBe(true);
  expect(getComposerDraftController("account-one")).toBeUndefined();
  expect(() => first.updateComposerDraft(key, { input: "Stale callback" })).toThrow("disposed");

  const saved = [...values.entries()];
  const restored = createComposerDraftStore("account-one");
  const release = restored.retain();
  expect(restored.readComposerDraft(key)).toMatchObject({ input: "Unsent input", references: [{ title: "Reference" }] });
  expect([...values.entries()]).toEqual(saved);
  await expect(restored.requestComposerSubmit("project", "conversation")).rejects.toThrow("unavailable");
  release();
});

test("account references and startup receipts stay isolated through closing and reopening the owner", () => {
  disk();
  const one = createComposerDraftStore("one"), two = createComposerDraftStore("two");
  const closeOne = one.retain(), closeTwo = two.retain();
  publishComposerDraftController("one", one);
  publishComposerDraftController("two", two);
  const key = composerDraftKey("");
  one.updateComposerDraft(key, { input: "First account" });
  two.updateComposerDraft(key, { input: "Second account" });
  const scope = { workbenchId: "canvas", workspaceKey: "workspace", draftId: "draft", revision: 1 };
  one.claimComposerDraftStart(scope);
  one.recordComposerDraftReceipt(scope, { sessionId: "session", runId: "run" });
  closeOne();
  expect(getComposerDraftController("two")).toBe(two);
  expect(two.readComposerDraft(key).input).toBe("Second account");
  const reopened = createComposerDraftStore("one");
  const release = reopened.retain();
  expect(reopened.readComposerDraft(key).input).toBe("First account");
  expect(reopened.readComposerDraftReceipt(scope)).toMatchObject({ state: "started", sessionId: "session", runId: "run" });
  expect(two.readComposerDraftReceipt(scope)).toBeUndefined();
  release(); closeTwo();
});
