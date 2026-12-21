import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useMemo,
  useRef,
  type SetStateAction,
} from "react";
import { createPreparedPanelSlots } from "./prepared-panel-slots";
import type { PanelTab } from "./PanelProvider";
import {
  closeTabs,
  focusPane,
  initialDockLayout,
  moveTabToRegion,
  openTab,
  openTabBeside,
  paneForTab,
  selectTab,
  type DockLayout,
  type SplitAxis,
} from "./dock-layout";
import {
  loadWorkspace,
  saveWorkspace,
  type MainPlacement,
  type WorkspaceSnapshot,
} from "./workspace-storage";

type RecordState = WorkspaceSnapshot & {
  id: string;
  scope: string;
  adoptedFrom?: string;
  loaded: boolean;
  changed: boolean;
  timer?: ReturnType<typeof setTimeout>;
};
const apply = <T>(next: SetStateAction<T>, current: T) =>
  typeof next === "function" ? (next as (value: T) => T)(current) : next;

/** Only visited conversations activate panels. Hidden panes may read their layout. */
export function useWorkspacePanels(
  projectId: string,
  sessionId: string,
  account = "",
  adoptedDraftSessionId?: string,
  main?: MainPlacement,
  restoreMain?: (layout: MainPlacement) => void,
) {
  const key = JSON.stringify([account, projectId, sessionId]);
  const restoredLayout = useRef(0);
  const byScope = useRef(new Map<string, RecordState>()).current;
  const byId = useRef(new Map<string, RecordState>()).current;
  const preparedSlots = useMemo(createPreparedPanelSlots, [account, projectId]);
  // Read once per candidate. The selected tab may later claim a bounded
  // inactive host slot, independently of the user's current dock.
  type LayoutRead = {
    id: string;
    pending: ReturnType<typeof loadWorkspace>;
    saved?: WorkspaceSnapshot | undefined;
  };
  const layouts = useRef(new Map<string, LayoutRead>()).current;
  const prepareLayout = useCallback((id: string, opening = false) => {
    const scope = JSON.stringify([account, projectId, id]);
    if (!id || byScope.has(scope) || layouts.has(scope)) return;
    const read: LayoutRead = { id: crypto.randomUUID(), pending: loadWorkspace(scope) };
    layouts.set(scope, read);
    const discard = () => {
      if (layouts.get(scope) === read) layouts.delete(scope);
      preparedSlots.release(read.id);
    };
    void read.pending.then(saved => {
      if (layouts.get(scope) !== read) return;
      read.saved = saved;
      if (saved) preparedSlots.prepare(read.id, projectId, id, saved, opening);
    }, discard);
    return discard;
  }, [account, projectId, layouts, byScope, preparedSlots]);
  const mainRef = useRef(main);
  mainRef.current = main;
  const [revision, render] = useReducer((value: number) => value + 1, 0);
  let current = byScope.get(key);
  if (!current) {
    const draftScope = JSON.stringify([account, projectId, ""]);
    const draft =
      sessionId && sessionId === adoptedDraftSessionId
        ? byScope.get(draftScope)
        : undefined;
    if (
      draft &&
      (draft.tabs.length ||
        draft.layout.visible.right ||
        draft.layout.visible.bottom)
    ) {
      // Move the workspace without remounting its tabs or rebinding their requests.
      byScope.delete(draftScope);
      draft.scope = key;
      draft.adoptedFrom = draftScope;
      draft.loaded = true;
      draft.changed = true;
      current = draft;
    } else {
      current = {
        id: layouts.get(key)?.id ?? crypto.randomUUID(),
        scope: key,
        version: 1,
        tabs: [],
        layout: initialDockLayout(),
        loaded: false,
        changed: false,
      };
      // Consume an already validated dock on the first selected render.
      // Detached main panes still need the coordinated restore below.
      const saved = layouts.get(key)?.saved;
      if (saved && !saved.main?.ids.length && !saved.main?.splits.length) {
        Object.assign(current, saved);
        current.loaded = true;
      }
      byId.set(current.id, current);
    }
    byScope.set(key, current);
  }
  const flush = useCallback((state: RecordState) => {
    clearTimeout(state.timer);
    if (!state.loaded || !state.changed) return;
    state.changed = false;
    const previousScope = state.adoptedFrom;
    delete state.adoptedFrom;
    void saveWorkspace(state.scope, { ...state, main: mainRef.current }, previousScope).catch((error) => {
      state.changed = true;
      if (previousScope) state.adoptedFrom = previousScope;
      console.error("Workspace checkpoint could not be saved", error);
    });
  }, []);
  const changed = useCallback(
    (state: RecordState) => {
      state.changed = true;
      clearTimeout(state.timer);
      state.timer = setTimeout(() => flush(state), 200);
      render();
    },
    [flush],
  );
  useEffect(() => {
    // Moving or resizing a retained main pane need not change the dock layout.
    for (const state of byId.values()) {
      if (state.loaded && state.tabs.some((tab) => tab.checkpoint?.reconnect)) changed(state);
    }
  }, [byId, main, changed]);
  useLayoutEffect(() => {
    const state = current;
    if (state.adoptedFrom) flush(state);
    const read = layouts.get(key);
    layouts.delete(key);
    if (read) preparedSlots.release(read.id);
    if (state.loaded) return;
    let alive = true;
    const pending = read?.pending ?? loadWorkspace(key);
    void pending
      .then((saved) => {
        if (!alive) return;
        // An explicit user action during startup takes precedence over an old snapshot.
        if (saved && !state.changed) {
          Object.assign(state, saved);
          restoredLayout.current++;
          if (saved.main) restoreMain?.(saved.main);
          render();
        }
        // A missing checkpoint changes only the write guard. Republishing
        // the dock would invalidate every consumer of an unchanged layout.
        state.loaded = true;
        if (state.changed) changed(state);
      })
      .catch((error) => {
        if (!alive) return;
        state.loaded = true;
        console.error("Workspace checkpoint could not be restored", error);
      });
    return () => {
      alive = false;
      flush(state);
    };
  }, [current, key, changed, flush, restoreMain, layouts, preparedSlots]);
  useEffect(() => {
    const save = () => byId.forEach(flush);
    const hide = () => {
      if (document.visibilityState === "hidden") save();
    };
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", hide);
    return () => {
      save();
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [byId, flush]);
  const setTabs = useCallback(
    (next: SetStateAction<PanelTab[]>) => {
      const state = current;
      const tabs = apply(next, state.tabs);
      if (tabs === state.tabs) return;
      state.tabs = tabs.map((tab) =>
        tab.instance ? tab : { ...tab, instance: crypto.randomUUID() },
      );
      changed(state);
    },
    [current, changed],
  );
  const setLayout = useCallback(
    (next: SetStateAction<DockLayout>) => {
      const state = current;
      const layout = apply(next, state.layout);
      if (layout === state.layout) return;
      state.layout = layout;
      changed(state);
    },
    [current, changed],
  );
  // A catalog refresh must not invalidate the dock and every parked panel.
  return useMemo(() => ({
    prepareLayout,
    preparedSlots,
    insertBeside(
      scope: string,
      source: PanelTab,
      target: PanelTab,
      axis: SplitAxis,
      main: boolean,
    ) {
      const state = byId.get(scope);
      if (
        !state ||
        !state.tabs.includes(source) ||
        state.tabs.some((tab) => tab.key === target.key)
      )
        return false;
      const layout = main
        ? target.mainOnly
          ? state.layout
          : {
              ...moveTabToRegion(openTab(state.layout, target.key), target.key, "right"),
              visible: state.layout.visible,
            }
        : openTabBeside(state.layout, source.key, target.key, axis, crypto.randomUUID());
      if (!main && state.layout === layout) return false;
      state.layout = layout;
      state.tabs = [...state.tabs, target];
      changed(state);
      return true;
    },
    origin(scope: string) {
      const state = byId.get(scope);
      if (!state) return;
      const [, projectId, sessionId] = JSON.parse(state.scope) as [
        string,
        string,
        string,
      ];
      return { projectId, sessionId };
    },
    close(scope: string, keys: ReadonlySet<string>) {
      const state = byId.get(scope);
      if (!state || !state.tabs.some((tab) => keys.has(tab.key))) return;
      state.tabs = state.tabs.filter((tab) => !keys.has(tab.key));
      state.layout = closeTabs(state.layout, [...keys]);
      changed(state);
    },
    restoreDockTab(scope: string, key: string) {
      const state = byId.get(scope);
      if (!state) return false;
      const pane = paneForTab(state.layout, key);
      if (!pane) return false;
      state.layout = focusPane(selectTab(state.layout, key), pane);
      changed(state);
      return true;
    },
    instance(scope: string, tabKey: string) {
      return byId.get(scope)?.tabs.find((tab) => tab.key === tabKey)?.instance;
    },
    checkpoint(scope: string, tabKey: string) {
      return byId.get(scope)?.tabs.find((tab) => tab.key === tabKey)
        ?.checkpoint;
    },
    workspaceKey: current.id,
    restoredLayout: restoredLayout.current,
    // Only the outgoing and incoming layouts can affect this paint. A
    // parked dock in a third session must not delay plain chat switches.
    needsDock(sessionId: string) {
      const scope = JSON.stringify([account, projectId, sessionId]);
      const state = byScope.get(scope) ?? layouts.get(scope)?.saved;
      return !!state && !!(
        state.tabs.length || state.layout.visible.right || state.layout.visible.bottom ||
        state.main?.ids.length || state.main?.splits.length
      );
    },
    tabs: current.tabs,
    setTabs,
    layout: current.layout,
    setLayout,
    retained: [...byId.values()].flatMap((state) =>
      state.tabs.map((tab) => ({ workspaceKey: state.id, tab })),
    ),
    update(
      scope: string,
      tabKey: string,
      instance: string | undefined,
      next: (tab: PanelTab) => PanelTab,
    ) {
      const state = byId.get(scope);
      if (!state || !state.tabs.some((tab) => tab.key === tabKey)) return;
      let modified = false;
      let retentionChanged = false;
      state.tabs = state.tabs.map((tab) => {
        if (tab.key !== tabKey || tab.instance !== instance) return tab;
        const value = next(tab);
        modified ||= value !== tab;
        retentionChanged ||= value.checkpoint?.reconnect !== tab.checkpoint?.reconnect;
        return value;
      });
      if (modified) changed(state);
      if (retentionChanged) flush(state);
    },
  }), [revision, byId, byScope, layouts, account, projectId, current, changed, flush, setLayout, setTabs, prepareLayout, preparedSlots]);
}
