import assert from "node:assert/strict";
import { test } from "node:test";
import {
  defaultSettingsNavigation,
  migrateSettingsNavigation,
  migrateRemoteConnectionsNavigation,
  moveSettingsNavigation,
  parseSettingsNavigation,
  removeSettingsNavigationGroup,
  resolveSettingsNavigation,
  UNGROUPED,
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
  assert(
    !removeSettingsNavigationGroup(next, "other").groups.some(
      (group) => group.id === "other",
    ),
  );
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
  for (const data of [null, "broken", "null", '{"groups":{}}'])
    assert.equal(parseSettingsNavigation(data), null);
});

test("application pages use finer owner-defined defaults", () => {
  const sections = [
    "theme",
    "accounts",
    "storage",
    "notifications",
    "models",
    "agent-launch",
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
        ["theme", "notifications", "network", "accounts", "storage"],
      ],
      ["models", ["models", "agent-launch", "plugins", "connectors"]],
      ["plugins", []],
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
    [["general", "network"], [], [], ["browser"], ["terminal"]],
  );
  const custom = moveSettingsNavigation(saved, "network", "custom:work");
  assert.deepEqual(
    migrateSettingsNavigation(custom, entries).groups.find(
      (group) => group.id === "custom:work",
    ),
    custom.groups.find((group) => group.id === "custom:work"),
  );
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

test("defaults follow the reference order regardless of contribution registration order", () => {
  const ordered = [
    [
      "general",
      "theme",
      "notifications",
      "network",
      "accounts",
      "plugin:yomni.pets",
      "storage",
      "plugin:yomni.usage",
    ],
    ["models", "plugins", "connectors"],
    [
      "plugin:yomni.browser",
      "plugin:yomni.terminal",
      "plugin:yomni.agents",
      "plugin:yomni.imagegen",
      "plugin:yomni.computer-use",
      "plugin:yomni.prompt-manager",
      "plugin:yomni.hooks",
    ],
    ["plugin:example.external"],
  ];
  const pages = ordered
    .flat()
    .reverse()
    .map((section) => ({ id: section, section }));
  assert.deepEqual(
    defaultSettingsNavigation(pages).groups.map((group) => group.items),
    ordered,
  );
});

test("every named category can be removed without losing pages or returning after reload", () => {
  let layout = defaultSettingsNavigation(entries);
  for (const id of ["application", "models", "plugins", "other"])
    layout = removeSettingsNavigationGroup(layout, id);
  assert.deepEqual(
    layout.groups.map((group) => group.id),
    [UNGROUPED],
  );
  assert.deepEqual(
    new Set(layout.groups[0].items),
    new Set(entries.map((entry) => entry.id)),
  );
  const restored = resolveSettingsNavigation(
    parseSettingsNavigation(JSON.stringify(layout)),
    [...entries, { id: "added", section: "plugin:example.added" }],
  );
  assert.deepEqual(
    restored.groups.map((group) => group.id),
    [UNGROUPED],
  );
  assert(restored.groups[0].items.includes("added"));
  assert.deepEqual(parseSettingsNavigation('{"groups":[]}'), { groups: [] });
});

test("an available known page joins its product category while a deleted category remains deleted", () => {
  const layout = defaultSettingsNavigation(entries);
  const page = { id: "pet", section: "plugin:yomni.pets" };
  assert(
    resolveSettingsNavigation(layout, [
      ...entries,
      page,
    ]).groups[0].items.includes("pet"),
  );
  const deleted = removeSettingsNavigationGroup(layout, "application");
  const result = resolveSettingsNavigation(deleted, [...entries, page]);
  assert(!result.groups.some((group) => group.id === "application"));
  assert(
    result.groups.find((group) => group.id === "other").items.includes("pet"),
  );
});

test("migration also relocates a disabled product page without losing its stored identity", () => {
  const saved = {
    groups: [
      { id: "application", items: ["general"] },
      { id: "other", items: ["page:yomni.computer-use"] },
    ],
  };
  const migrated = migrateSettingsNavigation(saved, entries);
  assert(
    migrated.groups
      .find((group) => group.id === "plugins")
      .items.includes("page:yomni.computer-use"),
  );
});

test("remote connections default beside models and migrate only its old uncategorized placement", () => {
  const pages = [
    { id: "models", section: "models" },
    { id: "remote", section: "remote" },
    { id: "extra", section: "plugin:extra" },
  ];
  assert.deepEqual(
    defaultSettingsNavigation(pages).groups.find(
      (group) => group.id === "models",
    ).items,
    ["models", "remote"],
  );
  const saved = {
    groups: [
      { id: "models", name: "My connections", items: ["models"] },
      { id: "other", items: ["remote", "extra"] },
      { id: "custom:test", name: "Custom", items: ["general"] },
    ],
  };
  const migrated = migrateRemoteConnectionsNavigation(saved, pages);
  assert.deepEqual(migrated.groups, [
    { id: "models", name: "My connections", items: ["models", "remote"] },
    { id: "other", items: ["extra"] },
    { id: "custom:test", name: "Custom", items: ["general"] },
  ]);
  const customized = { groups: [{ id: "custom:test", items: ["remote"] }] };
  assert.deepEqual(
    migrateRemoteConnectionsNavigation(customized, pages),
    customized,
  );
  assert.deepEqual(saved.groups[1].items, ["remote", "extra"]);
});
