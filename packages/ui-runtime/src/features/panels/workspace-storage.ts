import type { PanelTab } from "./PanelProvider";
import { panelFileTarget } from "./panel-file-target";
import {
  closeTabs,
  initialDockLayout,
  type DockLayout,
  type DockNode,
} from "./dock-layout";

export interface WorkspaceSnapshot {
  version: 1;
  tabs: PanelTab[];
  layout: DockLayout;
  main?: MainPlacement | undefined;
}
export interface MainPlacement {
  ids: readonly string[];
  splits: readonly DockNode[];
}

// The main strip refers to live panel instances, while IndexedDB must contain
// only stable workspace keys. Collapse splits whose other panes were temporary.
function mainPlacement(tabs: PanelTab[], main: MainPlacement | undefined, saving: boolean) {
  if (!main || !Array.isArray(main.ids) || !Array.isArray(main.splits)) return;
  const mapping = new Map<string, string>();
  for (const tab of tabs) {
    if (tab.instance && tab.checkpoint?.reconnect === true && !tab.transient && !tab.stageId && !tab.local)
      mapping.set(saving ? tab.instance : tab.key, saving ? tab.key : tab.instance);
  }
  const ids = new Set(main.ids.map((key) => mapping.get(key)).filter((id): id is string => !!id));
  if (!ids.size) return;
  const available = new Set(ids);
  const seen = new Set<DockNode>();
  function convert(node: DockNode): DockNode | undefined {
    if (!node || seen.has(node)) return;
    seen.add(node);
    if (node.kind === "pane") {
      const id = mapping.get(node.id);
      return id && available.delete(id) ? { kind: "pane", id } : undefined;
    }
    if (node.kind !== "split" || !["horizontal", "vertical"].includes(node.axis)) return;
    const first = convert(node.first);
    const second = convert(node.second);
    if (!first || !second) return first ?? second;
    return {
      kind: "split", id: saving ? node.id : crypto.randomUUID(), axis: node.axis, first, second,
      ratio: Number.isFinite(node.ratio) ? Math.max(0.15, Math.min(0.85, node.ratio)) : 0.5,
    };
  }
  const splits = main.splits.map(convert).filter((node): node is DockNode => node?.kind === "split");
  return { ids: [...ids], splits };
}
const database = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("yomni-panel-workspaces", 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore("workspaces");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
let connection: Promise<IDBDatabase> | undefined;
async function store(
  mode: IDBTransactionMode,
  key: string,
  value?: WorkspaceSnapshot,
  previousKey?: string,
) {
  const db = await (connection ??= database().catch((error) => {
    connection = undefined;
    throw error;
  }));
  return new Promise<unknown>((resolve, reject) => {
    const transaction = db.transaction("workspaces", mode);
    const workspaces = transaction.objectStore("workspaces");
    const request = value ? workspaces.put(value, key) : workspaces.get(key);
    if (previousKey) workspaces.delete(previousKey);
    // Let the panel start during the read success task. Writes must still
    // wait for the entire transaction (including the draft deletion).
    if (mode === "readonly") request.onsuccess = () => resolve(request.result);
    else transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
    transaction.onerror = () => reject(transaction.error);
  });
}
/** One transaction stores layout and checkpoints together. Runtime handles never cross restart. */
export async function saveWorkspace(
  key: string,
  value: WorkspaceSnapshot,
  previousKey?: string,
) {
  await store(
    "readwrite",
    key,
    {
      version: 1,
      main: mainPlacement(value.tabs, value.main, true),
      layout: closeTabs(value.layout, value.tabs.filter((tab) => tab.transient).map((tab) => tab.key)),
      tabs: value.tabs
        .filter((tab) => !tab.stageId && !tab.transient && tab.id !== "host.injected")
        .map(
          ({ nativeSurfaceId: _surface, instance: _instance, ...tab }) => tab,
        ),
    },
    previousKey,
  );
}
export async function loadWorkspace(
  key: string,
): Promise<WorkspaceSnapshot | undefined> {
  const value = (await store("readonly", key)) as WorkspaceSnapshot | undefined;
  if (!value || value.version !== 1 || !Array.isArray(value.tabs)) return;
  const tabs = value.tabs
    .filter(
      (tab) =>
        tab &&
        typeof tab.key === "string" &&
        typeof tab.id === "string" &&
        tab.id !== "host.plan-document" &&
        typeof tab.title === "string" &&
        typeof tab.sessionId === "string",
    )
    .map(({ nativeSurfaceId: _surface, instance: _instance, ...tab }) => {
      const target = panelFileTarget(tab.resource);
      return {
        ...tab,
        // A path-only reveal is an interaction. Restore the panel checkpoint's selection.
        ...(target?.navigationId && !target.located
          ? { resource: JSON.stringify({ path: target.path }) }
          : {}),
        instance: crypto.randomUUID(),
        restored: true,
      };
    });
  const keys = new Set(tabs.map((tab) => tab.key));
  const layout = initialDockLayout();
  const seen = new Set<string>();
  const assigned = new Set<string>();
  const node = (input: DockNode | null): DockNode | null => {
    if (!input || typeof input.id !== "string" || seen.has(input.id))
      return null;
    seen.add(input.id);
    if (input.kind === "pane") {
      const candidates = value.layout?.paneTabs?.[input.id];
      layout.paneTabs[input.id] = (
        Array.isArray(candidates) ? candidates : []
      ).filter((key) => {
        if (!keys.has(key) || assigned.has(key)) return false;
        assigned.add(key);
        return true;
      });
      const active = value.layout?.activeTabs?.[input.id];
      layout.activeTabs[input.id] =
        active && layout.paneTabs[input.id]!.includes(active)
          ? active
          : (layout.paneTabs[input.id]![0] ?? "");
      return { kind: "pane", id: input.id };
    }
    if (
      input.kind !== "split" ||
      !["horizontal", "vertical"].includes(input.axis)
    )
      return null;
    const first = node(input.first),
      second = node(input.second);
    return first && second
      ? {
          kind: "split",
          id: input.id,
          axis: input.axis,
          first,
          second,
          ratio: Number.isFinite(input.ratio)
            ? Math.max(0.15, Math.min(0.85, input.ratio))
            : 0.5,
        }
      : (first ?? second);
  };
  layout.paneTabs = {};
  layout.activeTabs = {};
  layout.regions = {
    right: node(value.layout?.regions?.right),
    bottom: node(value.layout?.regions?.bottom),
  };
  if (!layout.regions.right && !layout.regions.bottom)
    return { version: 1, tabs: [], layout: initialDockLayout() };
  layout.focusedPane = Object.hasOwn(layout.paneTabs, value.layout?.focusedPane)
    ? value.layout.focusedPane
    : Object.keys(layout.paneTabs)[0]!;
  layout.rightRatio = Number.isFinite(value.layout?.rightRatio)
    ? Math.max(0.15, Math.min(0.85, value.layout.rightRatio!))
    : 0.4;
  layout.bottomRatio = Number.isFinite(value.layout?.bottomRatio)
    ? Math.max(0.15, Math.min(0.72, value.layout.bottomRatio!))
    : 0.35;
  layout.expandedRegion =
    value.layout?.expandedRegion === "right" ||
    value.layout?.expandedRegion === "bottom"
      ? value.layout.expandedRegion
      : null;
  layout.visible = {
    right: value.layout?.visible?.right === true,
    bottom: value.layout?.visible?.bottom === true,
  };
  layout.expandedPane =
    typeof value.layout?.expandedPane === "string" &&
    layout.paneTabs[value.layout.expandedPane]?.includes(
      layout.activeTabs[value.layout.expandedPane] ?? "",
    )
      ? value.layout.expandedPane
      : null;
  const kept = tabs.filter((tab) => assigned.has(tab.key));
  return {
    version: 1,
    tabs: kept,
    main: mainPlacement(kept, value.main, false),
    layout,
  };
}
