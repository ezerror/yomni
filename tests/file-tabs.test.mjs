import { test } from "node:test";
import assert from "node:assert/strict";
import {
  openTab,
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
