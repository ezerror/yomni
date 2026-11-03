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
const applicationSections = new Set([
  "general",
  "theme",
  "models",
  "storage",
  "accounts",
  "notifications",
  "network",
  "approvals",
  "providers",
]);
export const APPLICATION_GROUP = "application";
export const OTHER_GROUP = "other";

export function defaultSettingsNavigation(
  entries: readonly SettingsNavigationEntry[],
): SettingsNavigationLayout {
  return {
    groups: [
      {
        id: APPLICATION_GROUP,
        items: entries
          .filter((entry) => applicationSections.has(entry.section))
          .map((entry) => entry.id),
      },
      {
        id: OTHER_GROUP,
        items: entries
          .filter((entry) => !applicationSections.has(entry.section))
          .map((entry) => entry.id),
      },
    ],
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
    if (!groupIds.has(APPLICATION_GROUP) || !groupIds.has(OTHER_GROUP))
      return null;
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
  const added = entries
    .filter((entry) => !known.has(entry.id))
    .map((entry) => entry.id);
  return {
    groups: saved.groups.map((group) => ({
      ...group,
      items:
        group.id === OTHER_GROUP
          ? [...group.items, ...added]
          : [...group.items],
    })),
  };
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
  if (groupId === APPLICATION_GROUP || groupId === OTHER_GROUP) return layout;
  const removed = layout.groups.find((group) => group.id === groupId);
  return {
    groups: layout.groups
      .filter((group) => group.id !== groupId)
      .map((group) => ({
        ...group,
        items:
          group.id === OTHER_GROUP
            ? [...group.items, ...(removed?.items ?? [])]
            : [...group.items],
      })),
  };
}
