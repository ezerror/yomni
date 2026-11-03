import assert from "node:assert/strict";
import { test } from "node:test";
import {
  defaultSettingsNavigation,
  moveSettingsNavigation,
  parseSettingsNavigation,
  removeSettingsNavigationGroup,
  resolveSettingsNavigation,
} from "../ui/settings-navigation-layout.ts";

const entries = [
  { id: "general", section: "general" },
  { id: "network", section: "network" },
  { id: "terminal", section: "plugin:terminal" },
  { id: "browser", section: "plugin:browser" },
];

test("settings owner supplies defaults; ordinary pages do not need category declarations", () => {
  const layout = defaultSettingsNavigation(entries);
  assert.deepEqual(
    layout.groups.map((group) => group.items),
    [
      ["general", "network"],
      ["terminal", "browser"],
    ],
  );
});
test("moves within and across categories without changing page identity", () => {
  const layout = defaultSettingsNavigation(entries);
  const moved = moveSettingsNavigation(
    moveSettingsNavigation(layout, "browser", "other", "terminal"),
    "network",
    "other",
    "terminal",
  );
  assert.deepEqual(
    moved.groups.map((group) => group.items),
    [["general"], ["browser", "network", "terminal"]],
  );
  assert.deepEqual(layout.groups[0].items, ["general", "network"]);
});
test("disabled pages retain their position even when other pages are rearranged", () => {
  const saved = moveSettingsNavigation(
    defaultSettingsNavigation(entries),
    "terminal",
    "application",
    "network",
  );
  const unavailable = entries.filter((entry) => entry.id !== "terminal");
  const changed = moveSettingsNavigation(
    resolveSettingsNavigation(saved, unavailable),
    "browser",
    "application",
  );
  const restored = resolveSettingsNavigation(changed, entries);
  assert.deepEqual(restored.groups[0].items, [
    "general",
    "terminal",
    "network",
    "browser",
  ]);
});
test("new pages join Other settings without overriding saved categories or order", () => {
  const saved = defaultSettingsNavigation(entries);
  saved.groups.push({ id: "custom:work", name: "Work", items: [] });
  const next = resolveSettingsNavigation(saved, [
    ...entries,
    { id: "new", section: "providers" },
  ]);
  assert.deepEqual(next.groups[1].items, ["terminal", "browser", "new"]);
  assert.equal(next.groups[2].name, "Work");
});
test("deleting a custom category returns pages to Other settings", () => {
  const saved = defaultSettingsNavigation(entries);
  saved.groups.push({ id: "custom:work", name: "Work", items: [] });
  const next = removeSettingsNavigationGroup(
    moveSettingsNavigation(saved, "terminal", "custom:work"),
    "custom:work",
  );
  assert.deepEqual(next.groups[1].items, ["browser", "terminal"]);
  assert.equal(next.groups.length, 2);
  assert.equal(removeSettingsNavigationGroup(next, "other"), next);
});
test("saved layouts round-trip; reset recomputes current defaults", () => {
  const custom = moveSettingsNavigation(
    defaultSettingsNavigation(entries),
    "terminal",
    "application",
  );
  assert.deepEqual(parseSettingsNavigation(JSON.stringify(custom)), custom);
  assert.deepEqual(
    resolveSettingsNavigation(null, entries),
    defaultSettingsNavigation(entries),
  );
});
test("unreadable preferences fall back to defaults rather than losing pages", () => {
  for (const data of [null, "broken", "null", '{"groups":[]}'])
    assert.equal(parseSettingsNavigation(data), null);
});
