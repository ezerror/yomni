import { test } from "node:test";
import assert from "node:assert/strict";
import {
  openTab,
  openFileLocation,
  closeTab,
  savedTab,
  updateTab,
  moveTabs,
  fileTabLabels,
  initialTabs,
} from "../ui/state/file-tabs.ts";
const file = (path) => ({ path, content: "disk", version: "1", size: 4 });

test("only matching file names need the shortest distinct parent suffix", () => {
  const paths = [
    "alpha/docs/guide.txt",
    "beta\\docs\\guide.txt",
    "gamma/notes/guide.txt",
    "alpha/docs/checklist.txt",
  ];
  const labels = fileTabLabels(paths);
  assert.deepEqual([...labels.values()], [
    { name: "guide.txt", directory: "alpha/docs" },
    { name: "guide.txt", directory: "beta/docs" },
    { name: "guide.txt", directory: "notes" },
    { name: "checklist.txt" },
  ]);
  assert.deepEqual(fileTabLabels([paths[0]]).get(paths[0]), { name: "guide.txt" });
});

test("distinguishes relative roots, absolute roots and nested directories", () => {
  const paths = ["index.txt", "/index.txt", "docs/index.txt", "/docs/index.txt", "C:\\index.txt"];
  assert.deepEqual(
    [...fileTabLabels(paths).values()].map(({ directory }) => directory),
    [".", "/", "docs", "/docs", "C:"],
  );
});

test("tabs deduplicate files and retain independent drafts", () => {
  let s = openTab(initialTabs, file("a"), true);
  s = updateTab(s, "a", (t) => ({ ...t, content: "draft" }));
  const draft = s.tabs[0];
  s = openTab(s, file("b"), true);
  s = openTab(s, { ...file("a"), version: "2", content: "external" }, true);
  assert.equal(s.tabs.length, 2);
  assert.equal(s.tabs[0], draft);
  assert.equal(s.selected, "a");
});
test("late save updates its own tab without overwriting newer edits or selection", () => {
  let s = openTab(initialTabs, file("a"), true);
  s = updateTab(s, "a", (t) => ({ ...t, content: "newer draft" }));
  s = openTab(s, file("b"), true);
  s = savedTab(s, "a", "2", "submitted draft");
  assert.equal(s.selected, "b");
  assert.equal(s.tabs[0].content, "newer draft");
  assert.equal(s.tabs[0].saved, "submitted draft");
  assert.equal(s.tabs[0].file.version, "2");
  s = closeTab(s, "a");
  s = savedTab(s, "a", "3", "late");
  assert.equal(s.tabs.length, 1);
});
test("close chooses adjacent tab; single mode replaces; directory moves update all tabs", () => {
  let s = openTab(
    openTab(initialTabs, file("dir/a"), true),
    file("dir/b"),
    true,
  );
  s = moveTabs(s, "dir", "other");
  assert.equal(s.selected, "other/b");
  assert.deepEqual(
    s.tabs.map((t) => t.file.path),
    ["other/a", "other/b"],
  );
  s = closeTab(s, "other/b");
  assert.equal(s.selected, "other/a");
  s = openTab(s, file("c"), false);
  assert.equal(s.tabs.length, 1);
  s = moveTabs(s, "c");
  assert.equal(s.tabs.length, 0);
  assert.equal(s.selected, undefined);
});

test("line navigation preserves drafts and reopens Markdown as source", () => {
  let state = openTab(initialTabs, file("a.md"), true, true);
  state = updateTab(state, "a.md", (tab) => ({
    ...tab,
    content: "unsaved",
    scroll: { edit: { top: 42, left: 0 } },
  }));
  state = openFileLocation(
    state,
    { ...file("a.md"), version: "2", content: "new disk" },
    true,
    true,
    { line: 150, navigationId: "first" },
  );
  assert.equal(state.tabs[0].content, "unsaved");
  assert.equal(state.tabs[0].preview, false);
  assert.equal(state.tabs[0].scroll, undefined);
  state = openFileLocation(state, file("a.md"), true, true, {
    line: 20,
    navigationId: "second",
  });
  assert.equal(state.tabs.length, 1);
  assert.equal(state.tabs[0].location.line, 20);
});
