import { test } from "node:test";
import assert from "node:assert/strict";
import {
  openTab,
  openFileLocation,
  closeTab,
  savedTab,
  updateTab,
  moveTabs,
  initialTabs,
} from "../ui/state/file-tabs.ts";
const file = (path) => ({ path, content: "disk", version: "1", size: 4 });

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

test("HTML preview navigation reuses the tab and keeps its draft", () => {
  let state = openTab(initialTabs, file("index.html"), true);
  state = updateTab(state, "index.html", (tab) => ({ ...tab, content: "draft" }));
  state = openFileLocation(state, file("index.html"), true, false, { preview: true });
  assert.equal(state.tabs.length, 1);
  assert.equal(state.tabs[0].preview, true);
  assert.equal(state.tabs[0].content, "draft");
  state = openFileLocation(state, file("index.html"), true, false, { line: 4 });
  assert.equal(state.tabs[0].preview, false);
  assert.equal(state.tabs[0].location.line, 4);
});
