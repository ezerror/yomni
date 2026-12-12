export type DockRegion = "right" | "bottom";
export type SplitAxis = "horizontal" | "vertical";
export type DockNode =
  | { kind: "pane"; id: string }
  | {
      kind: "split";
      id: string;
      axis: SplitAxis;
      first: DockNode;
      second: DockNode;
      ratio: number;
    };

export interface DockLayout {
  rightRatio?: number;
  bottomRatio?: number;
  expandedRegion?: DockRegion | null;
  expandedPane?: string | null;
  regions: Record<DockRegion, DockNode | null>;
  paneTabs: Record<string, string[]>;
  activeTabs: Record<string, string>;
  focusedPane: string;
  visible: Record<DockRegion, boolean>;
}

export const initialDockLayout = (): DockLayout => ({
  regions: { right: { kind: "pane", id: "right-root" }, bottom: null },
  paneTabs: { "right-root": [] },
  activeTabs: {},
  focusedPane: "right-root",
  visible: { right: false, bottom: false },
});

export function paneIds(node: DockNode | null): string[] {
  if (!node) return [];
  return node.kind === "pane"
    ? [node.id]
    : [...paneIds(node.first), ...paneIds(node.second)];
}

export function topRightPane(node: DockNode | null): string | undefined {
  if (!node) return undefined;
  return node.kind === "pane"
    ? node.id
    : topRightPane(node.axis === "horizontal" ? node.second : node.first);
}

export function visibleExpandedPane(layout: DockLayout): string | null {
  const pane = layout.expandedPane;
  if (!pane || !layout.paneTabs[pane]?.includes(layout.activeTabs[pane] ?? ""))
    return null;
  const region = regionForPane(layout, pane);
  return region && layout.visible[region] ? pane : null;
}

export function paneForTab(
  layout: DockLayout,
  key: string,
): string | undefined {
  return Object.keys(layout.paneTabs).find((id) =>
    layout.paneTabs[id]?.includes(key),
  );
}

export function selectTab(layout: DockLayout, key: string): DockLayout {
  const pane = paneForTab(layout, key);
  return pane
    ? {
        ...layout,
        focusedPane: pane,
        activeTabs: { ...layout.activeTabs, [pane]: key },
      }
    : layout;
}

export function showRegion(layout: DockLayout, region: DockRegion): DockLayout {
  const regions = { ...layout.regions };
  if (!regions[region])
    regions[region] = { kind: "pane", id: `${region}-root` };
  return {
    ...layout,
    regions,
    focusedPane: paneIds(regions[region])[0]!,
    visible: { ...layout.visible, [region]: true },
  };
}

export function focusPane(layout: DockLayout, pane: string): DockLayout {
  const region = regionForPane(layout, pane);
  return region
    ? {
        ...layout,
        focusedPane: pane,
        visible: { ...layout.visible, [region]: true },
      }
    : layout;
}

export function regionForPane(
  layout: DockLayout,
  pane: string,
): DockRegion | undefined {
  return paneIds(layout.regions.right).includes(pane)
    ? "right"
    : paneIds(layout.regions.bottom).includes(pane)
      ? "bottom"
      : undefined;
}

function replacePane(
  node: DockNode,
  id: string,
  replacement: DockNode,
): DockNode {
  if (node.kind === "pane") return node.id === id ? replacement : node;
  return {
    ...node,
    first: replacePane(node.first, id, replacement),
    second: replacePane(node.second, id, replacement),
  };
}

export function removePane(node: DockNode, id: string): DockNode | null {
  if (node.kind === "pane") return node.id === id ? null : node;
  const first = removePane(node.first, id);
  const second = removePane(node.second, id);
  return first && second ? { ...node, first, second } : (first ?? second);
}

function withTabRemoved(layout: DockLayout, key: string): DockLayout {
  const pane = paneForTab(layout, key);
  if (!pane) return layout;
  const remaining = layout.paneTabs[pane]!.filter((item) => item !== key);
  const paneTabs = { ...layout.paneTabs, [pane]: remaining };
  const activeTabs = { ...layout.activeTabs };
  if (activeTabs[pane] === key) activeTabs[pane] = remaining.at(-1) ?? "";
  const region = regionForPane(layout, pane);
  const emptiedExpandedRegion =
    region &&
    region === layout.expandedRegion &&
    paneIds(layout.regions[region]).every((id) => !paneTabs[id]?.length);
  return {
    ...layout,
    paneTabs,
    activeTabs,
    ...(emptiedExpandedRegion ? { expandedRegion: null } : {}),
  };
}

function collapseEmpty(layout: DockLayout, pane: string): DockLayout {
  if (layout.paneTabs[pane]?.length) return layout;
  const region = regionForPane(layout, pane);
  if (!region) return layout;
  // Retain the sole right pane as a launcher. Other empty panes disappear.
  if (region === "right" && paneIds(layout.regions.right).length === 1)
    return layout;
  const regions = {
    ...layout.regions,
    [region]: removePane(layout.regions[region]!, pane),
  };
  const paneTabs = { ...layout.paneTabs };
  const activeTabs = { ...layout.activeTabs };
  delete paneTabs[pane];
  delete activeTabs[pane];
  const focusedPane =
    layout.focusedPane === pane
      ? (paneIds(regions[region])[0] ?? paneIds(regions.right)[0]!)
      : layout.focusedPane;
  return {
    ...layout,
    regions,
    paneTabs,
    activeTabs,
    focusedPane,
    visible: {
      ...layout.visible,
      [region]: regions[region] !== null && layout.visible[region],
    },
  };
}

export function openTab(
  layout: DockLayout,
  key: string,
  preferred: DockRegion = "right",
): DockLayout {
  const existing = paneForTab(layout, key);
  if (existing) {
    const region = regionForPane(layout, existing)!;
    return {
      ...layout,
      focusedPane: existing,
      activeTabs: { ...layout.activeTabs, [existing]: key },
      visible: { ...layout.visible, [region]: true },
    };
  }
  const focusedRegion = regionForPane(layout, layout.focusedPane);
  const region =
    focusedRegion && layout.visible[focusedRegion] ? focusedRegion : preferred;
  const regions = { ...layout.regions };
  if (!regions[region])
    regions[region] = { kind: "pane", id: `${region}-root` };
  const pane =
    focusedRegion === region
      ? layout.focusedPane
      : paneIds(regions[region])[0]!;
  return {
    ...layout,
    regions,
    paneTabs: {
      ...layout.paneTabs,
      [pane]: [...(layout.paneTabs[pane] ?? []), key],
    },
    activeTabs: { ...layout.activeTabs, [pane]: key },
    focusedPane: pane,
    visible: { ...layout.visible, [region]: true },
  };
}

export function closeTabs(
  layout: DockLayout,
  keys: readonly string[],
): DockLayout {
  let next = layout;
  const affected = new Set<string>();
  for (const key of keys) {
    const pane = paneForTab(next, key);
    if (pane) affected.add(pane);
    next = withTabRemoved(next, key);
  }
  if (!affected.size) return layout;
  for (const pane of affected) next = collapseEmpty(next, pane);
  return removeEmptyBottom(next);
}

function removeEmptyBottom(layout: DockLayout): DockLayout {
  if (
    layout.regions.bottom &&
    paneIds(layout.regions.bottom).every(
      (pane) => !layout.paneTabs[pane]?.length,
    )
  ) {
    const paneTabs = { ...layout.paneTabs };
    const activeTabs = { ...layout.activeTabs };
    for (const pane of paneIds(layout.regions.bottom)) {
      delete paneTabs[pane];
      delete activeTabs[pane];
    }
    return {
      ...layout,
      regions: { ...layout.regions, bottom: null },
      visible: { ...layout.visible, bottom: false },
      paneTabs,
      activeTabs,
      focusedPane:
        regionForPane(layout, layout.focusedPane) === "bottom"
          ? paneIds(layout.regions.right)[0]!
          : layout.focusedPane,
    };
  }
  return layout;
}

/** Reorder within one pane without replacing panels or changing the selection. */
export function reorderTab(
  layout: DockLayout,
  key: string,
  target: string,
  edge: "before" | "after",
): DockLayout {
  if (key === target) return layout;
  const pane = paneForTab(layout, key);
  if (!pane || paneForTab(layout, target) !== pane) return layout;
  const previous = layout.paneTabs[pane]!;
  const next = previous.filter((item) => item !== key);
  const index = next.indexOf(target) + (edge === "after" ? 1 : 0);
  next.splice(index, 0, key);
  if (next.every((item, index) => item === previous[index])) return layout;
  return { ...layout, paneTabs: { ...layout.paneTabs, [pane]: next } };
}

export function moveTabToRegion(
  layout: DockLayout,
  key: string,
  region: DockRegion,
): DockLayout {
  const source = paneForTab(layout, key);
  if (!source) return layout;
  if (regionForPane(layout, source) === region) return layout;
  let next = withTabRemoved(layout, key);
  const regions = { ...next.regions };
  if (!regions[region])
    regions[region] = { kind: "pane", id: `${region}-root` };
  const destination = paneIds(regions[region])[0]!;
  next = {
    ...next,
    regions,
    paneTabs: {
      ...next.paneTabs,
      [destination]: [...(next.paneTabs[destination] ?? []), key],
    },
    activeTabs: { ...next.activeTabs, [destination]: key },
    focusedPane: destination,
    visible: { ...next.visible, [region]: true },
  };
  return removeEmptyBottom(collapseEmpty(next, source));
}

export function splitTab(
  layout: DockLayout,
  key: string,
  axis: SplitAxis,
  newPaneId: string,
): DockLayout {
  return splitDockPane(layout, key, axis, newPaneId);
}

/** Insert a newly opened panel alongside a source, leaving the source pane intact. */
export function openTabBeside(
  layout: DockLayout,
  source: string,
  key: string,
  axis: SplitAxis,
  newPaneId: string,
): DockLayout {
  if (paneForTab(layout, key)) return layout;
  return splitDockPane(layout, source, axis, newPaneId, key);
}

export function splitPaneTree(
  node: DockNode,
  source: string,
  axis: SplitAxis,
  target: string,
): DockNode {
  return replacePane(node, source, {
    kind: "split",
    id: `split-${target}`,
    axis,
    ratio: 0.5,
    first: { kind: "pane", id: source },
    second: { kind: "pane", id: target },
  });
}

function splitDockPane(
  layout: DockLayout,
  key: string,
  axis: SplitAxis,
  newPaneId: string,
  newKey?: string,
): DockLayout {
  const source = paneForTab(layout, key);
  if (!source || layout.paneTabs[newPaneId]) return layout;
  const region = regionForPane(layout, source)!;
  const remaining = newKey
    ? layout.paneTabs[source]!
    : layout.paneTabs[source]!.filter((item) => item !== key);
  return {
    ...layout,
    regions: {
      ...layout.regions,
      [region]: splitPaneTree(layout.regions[region]!, source, axis, newPaneId),
    },
    paneTabs: {
      ...layout.paneTabs,
      [source]: remaining,
      [newPaneId]: [newKey ?? key],
    },
    activeTabs: {
      ...layout.activeTabs,
      [source]: newKey
        ? key
        : layout.activeTabs[source] === key
          ? (remaining.at(-1) ?? "")
          : (layout.activeTabs[source] ?? remaining.at(-1) ?? ""),
      [newPaneId]: newKey ?? key,
    },
    ...(newKey ? { visible: { ...layout.visible, [region]: true } } : {}),
    ...(newKey && layout.expandedPane === source ? { expandedPane: null } : {}),
    focusedPane: newPaneId,
  };
}

export function resizeSplit(
  layout: DockLayout,
  splitId: string,
  ratio: number,
): DockLayout {
  return {
    ...layout,
    regions: {
      right: layout.regions.right && resizePaneTree(layout.regions.right, splitId, ratio),
      bottom: layout.regions.bottom && resizePaneTree(layout.regions.bottom, splitId, ratio),
    },
  };
}

export function resizePaneTree(node: DockNode, splitId: string, ratio: number): DockNode {
  if (node.kind === "pane") return node;
  if (node.id === splitId)
    return { ...node, ratio: Math.max(0.2, Math.min(0.8, ratio)) };
  const first = resizePaneTree(node.first, splitId, ratio);
  const second = resizePaneTree(node.second, splitId, ratio);
  return first === node.first && second === node.second ? node : { ...node, first, second };
}
