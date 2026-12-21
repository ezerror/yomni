import { visibleExpandedRegion } from "./dock-region-resize";
import { paneIds, visibleExpandedPane, type DockLayout } from "./dock-layout";
import type { PanelTab } from "./PanelProvider";
import type { WorkspaceSnapshot } from "./workspace-storage";

export function visibleDockTab(layout: DockLayout, key: string) {
  const expanded = visibleExpandedRegion(layout, layout.expandedRegion ?? null);
  const expandedPane = visibleExpandedPane(layout);
  return Object.entries(layout.activeTabs).some(
    ([pane, selected]) =>
      selected === key &&
      (!expandedPane || expandedPane === pane) &&
      (["right", "bottom"] as const).some(
        (region) =>
          (!expanded || expanded === region ||
            (expanded === "bottom" && region === "right")) &&
          layout.visible[region] &&
          paneIds(layout.regions[region]).includes(pane),
      ),
  );
}

type Slot = { workspaceKey: string; tab: PanelTab };

/** Keep speculative slot subscriptions out of the active layout and panel APIs. */
export function createPreparedPanelSlots() {
  let slots: readonly Slot[] = [];
  const opening = new WeakSet<PanelTab>();
  const preparing = new Set<string>();
  const pending = new Map<PanelTab, { promise: Promise<void>; resolve(): void; start?: (() => void) | undefined }>();
  function finish(tab: PanelTab) {
    pending.get(tab)?.resolve();
    pending.delete(tab);
  }
  const listeners = new Set<() => void>();
  function publish(next: Slot[]) {
    slots = next;
    for (const listener of listeners) listener();
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => slots,
    isOpening: (tab: PanelTab) => opening.has(tab),
    finish,
    whenReady(sessionId: string) {
      if (!pending.size) return;
      const jobs: Promise<void>[] = [];
      for (const [tab, task] of pending)
        if (tab.sessionId === sessionId) {
          task.start?.();
          task.start = undefined;
          jobs.push(task.promise);
        }
      if (jobs.length) return Promise.all(jobs).then(() => {});
    },
    // Bound worker pools and retained DOM across all speculative layouts.
    claim(workspaceKey: string, tab: PanelTab, start?: () => void) {
      if (preparing.size >= 3 ||
          !slots.some(slot => slot.workspaceKey === workspaceKey && slot.tab === tab))
        return;
      const key = JSON.stringify([workspaceKey, tab.key]);
      if (preparing.has(key)) return;
      preparing.add(key);
      pending.set(tab, { ...Promise.withResolvers<void>(), start });
      return () => {
        preparing.delete(key);
        finish(tab);
      };
    },
    prepare(workspaceKey: string, projectId: string, sessionId: string, saved: WorkspaceSnapshot, foreground = false) {
      if (saved.main?.ids.length || saved.main?.splits.length) return;
      const visible = saved.tabs.filter(tab =>
        tab.sessionId === sessionId &&
        (tab.projectId === undefined || tab.projectId === projectId) &&
        !tab.local && !tab.stageId && !tab.childSessionId && !tab.checkpoint?.reconnect &&
        tab.id !== "host.injected" && visibleDockTab(saved.layout, tab.key),
      );
      if (foreground) for (const tab of visible) opening.add(tab);
      if (visible.length) publish([...slots, ...visible.map(tab => ({ workspaceKey, tab }))]);
    },
    release(workspaceKey: string) {
      for (const entry of slots)
        if (entry.workspaceKey === workspaceKey) finish(entry.tab);
      const next = slots.filter(item => item.workspaceKey !== workspaceKey);
      if (next.length !== slots.length) publish(next);
    },
  };
}
