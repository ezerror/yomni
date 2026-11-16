import { useState } from "react";
import type { SidebarNavigationDrop } from "@yomni/ui";
import {
  parseWorkbenchPlacement,
  WORKBENCH_PLACEMENT_KEY,
} from "./workbench-placement";

export const NAVIGATION_LAYOUT_KEY = "yomni.sidebar.navigation-layout";
export type NavigationNode =
  | { kind: "entry"; id: string }
  | {
      kind: "group";
      id: string;
      name: string;
      collapsed: boolean;
      entries: string[];
    };
export interface NavigationLayout {
  top: NavigationNode[];
  bottom: NavigationNode[];
}
const zones = ["top", "bottom"] as const;
const entry = (id: string): NavigationNode => ({ kind: "entry", id });
const ids = (node: NavigationNode) =>
  node.kind === "entry" ? [node.id] : node.entries;

/** Preserve dormant contributions, while keeping every entry in exactly one place. */
export function parseNavigationLayout(
  raw: string | null,
  legacy: string | null = null,
): NavigationLayout {
  const fallback = (): NavigationLayout => ({
    top: parseWorkbenchPlacement(legacy).map(entry),
    bottom: [],
  });
  if (!raw) return fallback();
  try {
    const value = JSON.parse(raw);
    if (!value || !Array.isArray(value.top) || !Array.isArray(value.bottom))
      return fallback();
    const seen = new Set<string>();
    const groups = new Set<string>();
    const accept = (id: unknown): id is string => {
      if (typeof id !== "string" || !id || seen.has(id)) return false;
      seen.add(id);
      return true;
    };
    const result: NavigationLayout = { top: [], bottom: [] };
    for (const zone of zones) {
      for (const node of value[zone]) {
        if (node?.kind === "entry" && accept(node.id))
          result[zone].push(entry(node.id));
        else if (
          node?.kind === "group" &&
          typeof node.id === "string" &&
          node.id &&
          !groups.has(node.id) &&
          typeof node.name === "string" &&
          node.name.trim() &&
          Array.isArray(node.entries)
        ) {
          groups.add(node.id);
          const entries = node.entries.filter(accept);
          if (entries.length)
            result[zone].push({
              kind: "group",
              id: node.id,
              name: node.name.trim(),
              collapsed: node.collapsed === true,
              entries,
            });
        }
      }
    }
    return result;
  } catch {
    return fallback();
  }
}

export function resolveNavigationLayout(
  layout: NavigationLayout,
  available: readonly string[],
): NavigationLayout {
  const saved = new Set(zones.flatMap((zone) => layout[zone].flatMap(ids)));
  return {
    ...layout,
    top: [
      ...layout.top,
      ...[...new Set(available)].filter((id) => !saved.has(id)).map(entry),
    ],
  };
}

/** Pure operation shared by drag/drop and keyboard-accessible menu commands. */
export function moveNavigationNode(
  layout: NavigationLayout,
  drop: SidebarNavigationDrop,
  group?: { id: string; name: string },
): NavigationLayout {
  const next = structuredClone(layout);
  let source: NavigationNode | undefined;
  for (const zone of zones) {
    for (const node of next[zone]) {
      if (node.kind === drop.source.kind && node.id === drop.source.id)
        source = node;
      else if (
        drop.source.kind === "entry" &&
        node.kind === "group" &&
        node.entries.includes(drop.source.id)
      )
        source = entry(drop.source.id);
    }
  }
  if (
    !source ||
    (drop.target?.id === source.id && drop.target.kind === source.kind)
  )
    return layout;
  // Resolve the destination before removing the source; child indices may shift.
  const target = next[drop.zone].find(
    (node) => node.id === drop.target?.id && node.kind === drop.target.kind,
  );
  const parent =
    !target && drop.target?.kind === "entry"
      ? next[drop.zone].find(
          (node) =>
            node.kind === "group" && node.entries.includes(drop.target!.id),
        )
      : undefined;
  if (drop.target && !target && !parent) return layout;
  if (source.kind === "group" && parent?.id === source.id) return layout;
  for (const zone of zones) {
    next[zone] = next[zone].filter((node) => node !== source);
    if (source.kind === "entry") {
      for (const node of next[zone])
        if (node.kind === "group")
          node.entries = node.entries.filter((id) => id !== source!.id);
    }
  }
  const offset = drop.position === "before" ? 0 : 1;
  if (
    source.kind === "entry" &&
    target?.kind === "group" &&
    drop.position === "inside"
  ) {
    target.entries.push(source.id);
  } else if (source.kind === "entry" && parent?.kind === "group") {
    parent.entries.splice(
      parent.entries.indexOf(drop.target!.id) + offset,
      0,
      source.id,
    );
  } else if (
    source.kind === "entry" &&
    target?.kind === "entry" &&
    drop.position === "inside" &&
    group
  ) {
    next[drop.zone].splice(next[drop.zone].indexOf(target), 1, {
      kind: "group",
      ...group,
      collapsed: false,
      entries: [target.id, source.id],
    });
  } else {
    const anchor = target ?? parent;
    next[drop.zone].splice(
      anchor
        ? next[drop.zone].indexOf(anchor) + offset
        : next[drop.zone].length,
      0,
      source,
    );
  }
  for (const zone of zones)
    next[zone] = next[zone].filter(
      (node) => node.kind === "entry" || node.entries.length > 0,
    );
  return next;
}

export function dissolveNavigationGroup(
  layout: NavigationLayout,
  id: string,
): NavigationLayout {
  return Object.fromEntries(
    zones.map((zone) => [
      zone,
      layout[zone].flatMap((node) =>
        node.kind === "group" && node.id === id
          ? node.entries.map(entry)
          : [node],
      ),
    ]),
  ) as unknown as NavigationLayout;
}

export function useNavigationLayout(available: readonly string[]) {
  const [saved, setSaved] = useState(() =>
    parseNavigationLayout(
      localStorage.getItem(NAVIGATION_LAYOUT_KEY),
      localStorage.getItem(WORKBENCH_PLACEMENT_KEY),
    ),
  );
  const update = (change: (layout: NavigationLayout) => NavigationLayout) => {
    setSaved((previous) => {
      const next = change(resolveNavigationLayout(previous, available));
      localStorage.setItem(NAVIGATION_LAYOUT_KEY, JSON.stringify(next));
      return next;
    });
  };
  return {
    layout: resolveNavigationLayout(saved, available),
    move(drop: SidebarNavigationDrop, name: string) {
      const group =
        drop.position === "inside" &&
        drop.target?.kind === "entry" &&
        drop.source.kind === "entry"
          ? { id: `navigation-group:${crypto.randomUUID()}`, name }
          : undefined;
      update((layout) => moveNavigationNode(layout, drop, group));
      return group?.id;
    },
    rename(id: string, name: string) {
      if (!name.trim()) return;
      update(
        (layout) =>
          Object.fromEntries(
            zones.map((zone) => [
              zone,
              layout[zone].map((node) =>
                node.kind === "group" && node.id === id
                  ? { ...node, name: name.trim() }
                  : node,
              ),
            ]),
          ) as unknown as NavigationLayout,
      );
    },
    toggle(id: string) {
      update(
        (layout) =>
          Object.fromEntries(
            zones.map((zone) => [
              zone,
              layout[zone].map((node) =>
                node.kind === "group" && node.id === id
                  ? { ...node, collapsed: !node.collapsed }
                  : node,
              ),
            ]),
          ) as unknown as NavigationLayout,
      );
    },
    dissolve(id: string) {
      update((layout) => dissolveNavigationGroup(layout, id));
    },
  };
}
