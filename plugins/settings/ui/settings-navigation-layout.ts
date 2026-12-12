export interface SettingsNavigationEntry {
  id: string;
  section: string;
}
export interface SettingsNavigationGroup {
  id: string;
  name?: string;
  items: string[];
}
export interface SettingsNavigationLayout {
  groups: SettingsNavigationGroup[];
}

// Product defaults belong to the settings owner, rather than contributing plugins.
export const APPLICATION_GROUP = "application";
export const MODELS_GROUP = "models";
export const PLUGINS_GROUP = "plugins";
export const OTHER_GROUP = "other";
export const UNGROUPED = "ungrouped";
// One-time product navigation changes, expressed in section IDs rather than plugin owners.
export function migrateSettingsNavigation(
  layout: SettingsNavigationLayout | null,
  entries: readonly SettingsNavigationEntry[],
): SettingsNavigationLayout | null {
  if (!layout) return null;
  const custom = layout.groups.filter(
    (group) => !isDefaultSettingsGroup(group.id),
  );
  const customItems = new Set(custom.flatMap((group) => group.items));
  // Retain the placement of currently disabled plugin pages during migration too.
  const missingPages = layout.groups
    .flatMap((group) => group.items)
    .filter(
      (id) =>
        id.startsWith("page:") && !entries.some((entry) => entry.id === id),
    )
    .map((id) => ({ id, section: `plugin:${id.slice("page:".length)}` }));
  const defaults = defaultSettingsNavigation([...entries, ...missingPages]);
  const assigned = new Set(defaults.groups.flatMap((group) => group.items));
  const oldNames = new Set([
    "通用设置",
    "General settings",
    "模型与连接",
    "Models and connections",
    "插件与运行",
    "Plugins and execution",
    "其他设置",
    "Other settings",
  ]);
  return {
    groups: [
      ...defaults.groups.map((group) => {
        const previous = layout.groups.find((item) => item.id === group.id);
        return {
          ...group,
          ...(previous?.name && !oldNames.has(previous.name)
            ? { name: previous.name }
            : {}),
          items: [
            ...group.items.filter((id) => !customItems.has(id)),
            ...(previous?.items ?? []).filter(
              (id) => !assigned.has(id) && !customItems.has(id),
            ),
          ],
        };
      }),
      ...custom,
    ],
  };
}
const defaultGroups = [
  {
    id: APPLICATION_GROUP,
    sections: [
      "general",
      "theme",
      "notifications",
      "network",
      "accounts",
      "plugin:yomni.pets",
      "storage",
      "plugin:yomni.usage",
    ],
  },
  {
    id: MODELS_GROUP,
    sections: ["models", "agent-launch", "plugins", "connectors", "remote"],
  },
  {
    id: PLUGINS_GROUP,
    sections: [
      "plugin:yomni.browser",
      "plugin:yomni.terminal",
      "plugin:yomni.agents",
      "plugin:yomni.imagegen",
      "plugin:yomni.computer-use",
      "plugin:yomni.prompt-manager",
      "plugin:yomni.hooks",
    ],
  },
  { id: OTHER_GROUP, sections: [] },
];
export const isDefaultSettingsGroup = (id: string) =>
  defaultGroups.some((group) => group.id === id);

export function defaultSettingsNavigation(
  entries: readonly SettingsNavigationEntry[],
): SettingsNavigationLayout {
  return {
    groups: defaultGroups.map((group) => ({
      id: group.id,
      items:
        group.id === OTHER_GROUP
          ? entries
              .filter(
                (entry) =>
                  !defaultGroups.some((candidate) =>
                    candidate.sections.includes(entry.section),
                  ),
              )
              .map((entry) => entry.id)
          : group.sections.flatMap((section) =>
              entries
                .filter((entry) => entry.section === section)
                .map((entry) => entry.id),
            ),
    })),
  };
}

export function parseSettingsNavigation(
  value: string | null,
): SettingsNavigationLayout | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as SettingsNavigationLayout;
    if (!Array.isArray(parsed.groups)) return null;
    const groupIds = new Set<string>(),
      itemIds = new Set<string>();
    const groups: SettingsNavigationGroup[] = [];
    for (const group of parsed.groups) {
      if (
        !group ||
        typeof group.id !== "string" ||
        groupIds.has(group.id) ||
        !Array.isArray(group.items)
      )
        return null;
      groupIds.add(group.id);
      groups.push({
        id: group.id,
        ...(typeof group.name === "string" ? { name: group.name } : {}),
        items: group.items.filter((id): id is string => {
          if (typeof id !== "string" || itemIds.has(id)) return false;
          itemIds.add(id);
          return true;
        }),
      });
    }
    return { groups };
  } catch {
    return null;
  }
}

export function resolveSettingsNavigation(
  saved: SettingsNavigationLayout | null,
  entries: readonly SettingsNavigationEntry[],
): SettingsNavigationLayout {
  if (!saved) return defaultSettingsNavigation(entries);
  const known = new Set(saved.groups.flatMap((group) => group.items));
  const groups = saved.groups.map((group) => ({
    ...group,
    items: [...group.items],
  }));
  for (const entry of entries.filter((item) => !known.has(item.id))) {
    const preferred =
      defaultGroups.find((group) => group.sections.includes(entry.section))
        ?.id ?? OTHER_GROUP;
    let target =
      groups.find((group) => group.id === preferred) ??
      groups.find((group) => group.id === OTHER_GROUP) ??
      groups.find((group) => group.id === UNGROUPED);
    if (!target) {
      target = { id: UNGROUPED, items: [] };
      groups.push(target);
    }
    target.items.push(entry.id);
  }
  return { groups };
}

export function moveSettingsNavigation(
  layout: SettingsNavigationLayout,
  itemId: string,
  groupId: string,
  beforeId?: string,
): SettingsNavigationLayout {
  if (
    itemId === beforeId ||
    !layout.groups.some((group) => group.id === groupId)
  )
    return layout;
  if (!layout.groups.some((group) => group.items.includes(itemId)))
    return layout;
  return {
    groups: layout.groups.map((group) => {
      const items = group.items.filter((id) => id !== itemId);
      if (group.id === groupId) {
        const index = beforeId === undefined ? -1 : items.indexOf(beforeId);
        items.splice(index < 0 ? items.length : index, 0, itemId);
      }
      return { ...group, items };
    }),
  };
}

export function removeSettingsNavigationGroup(
  layout: SettingsNavigationLayout,
  groupId: string,
): SettingsNavigationLayout {
  const removed = layout.groups.find((group) => group.id === groupId);
  if (!removed) return layout;
  const groups = layout.groups
    .filter((group) => group.id !== groupId)
    .map((group) => ({ ...group, items: [...group.items] }));
  if (removed.items.length) {
    let target =
      groups.find((group) => group.id === OTHER_GROUP) ??
      groups.find((group) => group.id === UNGROUPED);
    if (!target) {
      target = { id: UNGROUPED, items: [] };
      groups.push(target);
    }
    target.items.push(...removed.items);
  }
  return { groups };
}

/** Move the previously uncategorized remote page without resetting customized groups. */
export function migrateRemoteConnectionsNavigation(
  layout: SettingsNavigationLayout | null,
  entries: readonly SettingsNavigationEntry[],
): SettingsNavigationLayout | null {
  if (!layout) return null;
  const remote = new Set(
    entries
      .filter((entry) => entry.section === "remote")
      .map((entry) => entry.id),
  );
  const misplaced =
    layout.groups
      .find((group) => group.id === OTHER_GROUP)
      ?.items.filter((id) => remote.has(id)) ?? [];
  if (!misplaced.length) return layout;
  const groups = layout.groups.map((group) => ({
    ...group,
    items: group.items.filter((id) => !misplaced.includes(id)),
  }));
  let target = groups.find((group) => group.id === MODELS_GROUP);
  if (!target) {
    target = { id: MODELS_GROUP, items: [] };
    groups.push(target);
  }
  target.items.push(...misplaced);
  return { groups };
}
