import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyDiskSnapshot,
  conflictReview,
  resolveConflict,
} from "../ui/state/file-conflict.ts";
import { savedTab, moveTabs } from "../ui/state/file-tabs.ts";

const file = (content, version = "1") => ({
  path: "a.txt",
  content,
  version,
  size: content.length,
});
const draft = (content = "my edits") => ({
  file: file("base"),
  saved: "base",
  content,
  preview: true,
});

test("external changes preserve the original save baseline and independent draft", () => {
  const before = draft();
  const disk = file("external", "2");
  const conflicted = applyDiskSnapshot(before, disk);
  assert.equal(conflicted.file, before.file);
  assert.equal(conflicted.content, "my edits");
  assert.equal(conflicted.saved, "base");
  assert.equal(conflicted.conflict.disk, disk);
  assert.equal(conflicted.preview, false);
  assert.deepEqual(conflictReview(conflicted), {
    oldContent: "external",
    newContent: "my edits",
    oldIsDisk: true,
  });
});

test("edit/accept select new, reject selects old; resolution itself never writes", () => {
  const conflicted = applyDiskSnapshot(draft(), file("external", "2"));
  for (const action of ["edit", "accept", "reject"]) {
    const next = resolveConflict(conflicted, action);
    assert.equal(next.content, action === "reject" ? "external" : "my edits");
    assert.equal(next.saved, "external");
    assert.equal(next.file.version, "2");
    assert.equal(next.conflict, undefined);
    assert.equal(next.editorRevision, 1);
  }
  assert.equal(conflicted.content, "my edits");
  assert.equal(conflicted.file.version, "1");
});

test("untouched review uses local as old and disk as new, matching Codex", () => {
  const tab = { ...draft("base"), conflict: { disk: file("external", "2") } };
  assert.deepEqual(conflictReview(tab), {
    oldContent: "base",
    newContent: "external",
    oldIsDisk: false,
  });
  assert.equal(resolveConflict(tab, "reject").content, "base");
  assert.equal(resolveConflict(tab, "accept").content, "external");
});

test("further disk changes rebase the review only, not the draft baseline", () => {
  const first = applyDiskSnapshot(draft(), file("external", "2"));
  const second = applyDiskSnapshot(first, file("new external", "3"));
  assert.equal(second.file.version, "1");
  assert.equal(second.saved, "base");
  assert.equal(second.content, "my edits");
  assert.equal(conflictReview(second).oldContent, "new external");
  assert.equal(resolveConflict(second, "accept").file.version, "3");
});

test("identical disk writes and clean refreshes do not manufacture conflicts", () => {
  const same = applyDiskSnapshot(draft(), file("my edits", "2"));
  assert.equal(same.content, same.saved);
  assert.equal(same.conflict, undefined);
  const baseRewrite = applyDiskSnapshot(draft(), file("base", "2"));
  assert.equal(baseRewrite.content, "my edits");
  assert.equal(baseRewrite.saved, "base");
  assert.equal(baseRewrite.file.version, "2");
  const clean = applyDiskSnapshot(draft("base"), file("external", "2"));
  assert.equal(clean.content, "external");
  assert.equal(clean.conflict, undefined);
});

test("non-text replacements keep the draft; unrelated and late saves stay isolated", () => {
  const original = draft();
  const readonly = applyDiskSnapshot(original, {
    ...file("", "2"),
    readOnly: true,
    previewKind: "unsupported",
  });
  assert.equal(readonly.content, original.content);
  assert.equal(readonly.file, original.file);
  assert.equal(readonly.conflict, undefined);
  assert.equal(readonly.externalChange, "modified");
  assert.equal(
    applyDiskSnapshot(original, { ...file("other"), path: "b.txt" }),
    original,
  );
  const conflicted = applyDiskSnapshot(original, file("external", "2"));
  const resolved = resolveConflict(conflicted, "accept");
  const state = savedTab(
    { selected: "b.txt", tabs: [{ ...resolved, content: "newer edits" }] },
    "a.txt",
    "3",
    "my edits",
  );
  assert.equal(state.selected, "b.txt");
  assert.equal(state.tabs[0].content, "newer edits");
  assert.equal(state.tabs[0].saved, "my edits");
  assert.equal(state.tabs[0].file.version, "3");
});

test("rename carries the reviewed snapshot to the new path", () => {
  const tab = applyDiskSnapshot(draft(), file("external", "2"));
  const state = moveTabs(
    { selected: "a.txt", tabs: [tab] },
    "a.txt",
    "renamed.txt",
  );
  assert.equal(state.tabs[0].conflict.disk.path, "renamed.txt");
  assert.equal(resolveConflict(state.tabs[0], "edit").file.path, "renamed.txt");
});

test("save acknowledgements retain the editor session; external reloads advance it", () => {
  const tab = { ...draft(), editorRevision: 4 };
  const saved = savedTab(
    { selected: "a.txt", tabs: [tab] },
    "a.txt",
    "2",
    "my edits",
  ).tabs[0];
  assert.equal(saved.editorRevision, 4);
  const refreshed = applyDiskSnapshot(saved, file("external", "3"));
  assert.equal(refreshed.editorRevision, 5);
  assert.equal(refreshed.content, "external");
  const rewritten = applyDiskSnapshot(saved, file("my edits", "3"));
  assert.equal(rewritten.editorRevision, 4);
});
