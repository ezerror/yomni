import { useWorkspaceAccount } from "../accounts/AccountGate";
import {
  useCallback,
  useEffect,
  useReducer,
  useRef,
  type SetStateAction,
} from "react";
import type { PanelTab } from "./PanelProvider";
import { initialDockLayout, type DockLayout } from "./dock-layout";
import {
  loadWorkspace,
  saveWorkspace,
  type WorkspaceSnapshot,
} from "./workspace-storage";

type RecordState = WorkspaceSnapshot & {
  loaded: boolean;
  changed: boolean;
  timer?: ReturnType<typeof setTimeout>;
};
const apply = <T>(next: SetStateAction<T>, current: T) =>
  typeof next === "function" ? (next as (value: T) => T)(current) : next;

/** Only visited conversations are loaded. Warm panels remain mounted and suspended. */
export function useWorkspacePanels(projectId: string, sessionId: string) {
  const account = useWorkspaceAccount();
  const key = JSON.stringify([account, projectId, sessionId]);
  const records = useRef(new Map<string, RecordState>());
  const [, render] = useReducer((value: number) => value + 1, 0);
  let current = records.current.get(key);
  if (!current) {
    current = {
      version: 1,
      tabs: [],
      layout: initialDockLayout(),
      loaded: false,
      changed: false,
    };
    records.current.set(key, current);
  }
  const flush = useCallback((scope: string, state: RecordState) => {
    clearTimeout(state.timer);
    if (!state.loaded || !state.changed) return;
    state.changed = false;
    void saveWorkspace(scope, state).catch((error) => {
      state.changed = true;
      console.error("Workspace checkpoint could not be saved", error);
    });
  }, []);
  const changed = useCallback(
    (scope: string, state: RecordState) => {
      state.changed = true;
      clearTimeout(state.timer);
      state.timer = setTimeout(() => flush(scope, state), 200);
      render();
    },
    [flush],
  );
  useEffect(() => {
    const state = records.current.get(key)!;
    if (state.loaded) return;
    let alive = true;
    void loadWorkspace(key)
      .then((saved) => {
        if (!alive) return;
        // An explicit user action during startup takes precedence over an old snapshot.
        if (saved && !state.changed) Object.assign(state, saved);
        state.loaded = true;
        render();
        if (state.changed) changed(key, state);
      })
      .catch((error) => {
        if (!alive) return;
        state.loaded = true;
        render();
        console.error("Workspace checkpoint could not be restored", error);
      });
    return () => {
      alive = false;
      flush(key, state);
    };
  }, [key, changed, flush]);
  useEffect(() => {
    const save = () =>
      records.current.forEach((state, scope) => flush(scope, state));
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
  }, [flush]);
  const setTabs = useCallback(
    (next: SetStateAction<PanelTab[]>) => {
      const state = records.current.get(key)!;
      const tabs = apply(next, state.tabs);
      if (tabs === state.tabs) return;
      state.tabs = tabs.map((tab) =>
        tab.instance ? tab : { ...tab, instance: crypto.randomUUID() },
      );
      changed(key, state);
    },
    [key, changed],
  );
  const setLayout = useCallback(
    (next: SetStateAction<DockLayout>) => {
      const state = records.current.get(key)!;
      const layout = apply(next, state.layout);
      if (layout === state.layout) return;
      state.layout = layout;
      changed(key, state);
    },
    [key, changed],
  );
  return {
    instance(scope: string, tabKey: string) {
      return records.current.get(scope)?.tabs.find((tab) => tab.key === tabKey)
        ?.instance;
    },
    checkpoint(scope: string, tabKey: string) {
      return records.current.get(scope)?.tabs.find((tab) => tab.key === tabKey)
        ?.checkpoint;
    },
    workspaceKey: key,
    tabs: current.tabs,
    setTabs,
    layout: current.layout,
    setLayout,
    retained: [...records.current].flatMap(([workspaceKey, state]) =>
      state.tabs.map((tab) => ({ workspaceKey, tab })),
    ),
    update(
      scope: string,
      tabKey: string,
      instance: string | undefined,
      next: (tab: PanelTab) => PanelTab,
    ) {
      const state = records.current.get(scope);
      if (!state || !state.tabs.some((tab) => tab.key === tabKey)) return;
      let modified = false;
      state.tabs = state.tabs.map((tab) => {
        if (tab.key !== tabKey || tab.instance !== instance) return tab;
        const value = next(tab);
        modified ||= value !== tab;
        return value;
      });
      if (modified) changed(scope, state);
    },
  };
}
