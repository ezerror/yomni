import assert from "node:assert/strict";
import { test } from "node:test";
import {
  defaultSettingsNavigation,
  migrateSettingsNavigation,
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
    [["general", "network"], [], [], ["terminal", "browser"]],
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
    [["general"], [], [], ["browser", "network", "terminal"]],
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
  assert.deepEqual(next.groups.find((group) => group.id === "other").items, [
    "terminal",
    "browser",
    "new",
  ]);
  assert.equal(next.groups.at(-1).name, "Work");
});
test("deleting a custom category returns pages to Other settings", () => {
  const saved = defaultSettingsNavigation(entries);
  saved.groups.push({ id: "custom:work", name: "Work", items: [] });
  const next = removeSettingsNavigationGroup(
    moveSettingsNavigation(saved, "terminal", "custom:work"),
    "custom:work",
  );
  assert.deepEqual(next.groups.find((group) => group.id === "other").items, [
    "browser",
    "terminal",
  ]);
  assert.equal(next.groups.length, 4);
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

test("application pages use finer owner-defined defaults", () => {
  const sections = [
    "theme",
    "accounts",
    "storage",
    "notifications",
    "models",
    "connectors",
    "network",
    "plugins",
    "plugin:terminal",
  ];
  assert.deepEqual(
    defaultSettingsNavigation(
      sections.map((section) => ({ id: section, section })),
    ).groups.map((group) => [group.id, group.items]),
    [
      [
        "application",
        ["theme", "accounts", "storage", "notifications", "network"],
      ],
      ["models", ["models", "connectors"]],
      ["plugins", ["plugins"]],
      ["other", ["plugin:terminal"]],
    ],
  );
});

test("upgrades existing product groups while preserving custom categories and unrelated order", () => {
  const saved = {
    groups: [
      { id: "application", items: ["general"] },
      { id: "plugins", items: ["network"] },
      { id: "other", items: ["browser"] },
      { id: "custom:work", name: "Work", items: ["terminal"] },
    ],
  };
  const upgraded = migrateSettingsNavigation(saved, entries);
  assert.deepEqual(
    upgraded.groups.map((group) => group.items),
    [["general", "network"], [], ["browser"], ["terminal"]],
  );
  const custom = moveSettingsNavigation(saved, "network", "custom:work");
  assert.deepEqual(migrateSettingsNavigation(custom, entries), custom);
});

test("existing two-group custom arrangements are preserved until explicit reset", () => {
  const saved = {
    groups: [
      { id: "application", items: ["network", "general"] },
      { id: "other", items: ["browser"] },
      { id: "custom:work", name: "Work", items: ["terminal"] },
    ],
  };
  const parsed = parseSettingsNavigation(JSON.stringify(saved));
  assert.deepEqual(resolveSettingsNavigation(parsed, entries), saved);
  assert.deepEqual(
    resolveSettingsNavigation(null, entries).groups.map((group) => group.id),
    ["application", "models", "plugins", "other"],
  );
});
