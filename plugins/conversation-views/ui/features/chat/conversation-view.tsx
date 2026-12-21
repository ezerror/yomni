import type { SessionId } from "@yomni/contracts";
import { useSyncExternalStore, type ReactNode } from "react";
import type { ConversationWorkflowSnapshot } from "@yomni/contracts/conversation-workflow";

export type ConversationView = {
  active: ConversationWorkflowSnapshot | null;
  generation: number;
};

export function createConversationView() {
  let snapshot: ConversationView = { active: null, generation: 0 };
  let background = snapshot;
  let dock = snapshot;
  let stage: ConversationView | undefined;
  let editor: { id: string } | undefined;
  let preparation: { finish(error?: unknown): void } | undefined;
  let surfaceOwners = 0;
  type DockReadiness = (id: string) => Promise<void> | undefined;
  const dockOwners = new Map<(sessionId: string) => boolean, DockReadiness | undefined>();
  function pendingDock(id: string) {
    for (const check of dockOwners.values()) {
      const pending = check?.(id);
      if (pending) return pending;
    }
  }
  let backgroundPending = false;
  const listeners = new Set<() => void>();
  const scopedListeners = new Set<() => void>();
  const backgroundListeners = new Set<() => void>();
  const dockListeners = new Set<() => void>();
  const stageListeners = new Set<() => void>();
  const intents = new Set<(id: SessionId, signal: AbortSignal) => void>();
  const readyListeners = new Set<() => void>();
  const chatReadiness = new Map<string, ConversationWorkflowSnapshot>();
  const subscribe = (set: Set<() => void>, listener: () => void) => {
    set.add(listener);
    return () => { set.delete(listener); };
  };
  const notify = (set: Set<() => void>) => { for (const listener of set) listener(); };
  const ready = (active: ConversationWorkflowSnapshot) =>
    chatReadiness.get(active.id) === active;
  function settleIfReady() {
    if (stage?.active && ready(stage.active)) preparation?.finish();
  }
  function flushDock() {
    if (dock === snapshot) return;
    dock = snapshot;
    notify(dockListeners);
  }
  function flushBackground() {
    backgroundPending = false;
    flushDock();
    if (background === snapshot) return;
    background = snapshot;
    notify(backgroundListeners);
  }
  function clearStage() {
    preparation?.finish(new Error("Conversation preparation cancelled"));
    if (!stage && !editor) return;
    editor = undefined;
    stage = undefined;
    notify(stageListeners);
  }
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => subscribe(listeners, listener),
    getBackground: () => background,
    getDock: () => dock,
    subscribeDock: (listener: () => void) => subscribe(dockListeners, listener),
    subscribeBackground: (listener: () => void) => subscribe(backgroundListeners, listener),
    getStage: () => stage,
    onIntent(listener: (id: SessionId, signal: AbortSignal) => void) {
      intents.add(listener);
      return () => { intents.delete(listener); };
    },
    suggest(id: SessionId, signal: AbortSignal) {
      if (!signal.aborted && !stage && !editor && snapshot.active?.id !== id)
        for (const listener of intents) listener(id, signal);
    },
    getOpeningEditor: () => editor?.id,
    // The selected session is known before its transcript arrives. Its
    // scoped slot can start loading without reading a draft or publishing UI.
    openEditor(id: string) {
      const request = { id };
      editor = request;
      notify(stageListeners);
      return () => {
        if (editor !== request) return;
        editor = undefined;
        notify(stageListeners);
      };
    },
    subscribeStage: (listener: () => void) => subscribe(stageListeners, listener),
    subscribeReady: (listener: () => void) => subscribe(readyListeners, listener),
    attachDock(needsDock: (sessionId: string) => boolean = () => true, pending?: DockReadiness) {
      const owner = (sessionId: string) => needsDock(sessionId);
      dockOwners.set(owner, pending);
      return () => { dockOwners.delete(owner); };
    },
    pendingDock,
    attachSurface() {
      surfaceOwners++;
      return () => {
        if (--surfaceOwners === 0) {
          clearStage();
          // The shell can keep the status bar mounted while a terminal replaces the chat.
          chatReadiness.clear();
        }
      };
    },
    canPrepare: () => surfaceOwners > 0,
    isReady: ready,
    getPreparedChat: (id: string) => chatReadiness.get(id),
    cancelPreparation: clearStage,
    forgetChat(active: ConversationWorkflowSnapshot) {
      if (chatReadiness.get(active.id) === active) chatReadiness.delete(active.id);
    },
    settleChat(active: ConversationWorkflowSnapshot, error?: unknown) {
      if (error != null) {
        if (stage?.active === active) preparation?.finish(error);
        return;
      }
      chatReadiness.set(active.id, active);
      settleIfReady();
      notify(readyListeners);
    },
    prepare(active: ConversationWorkflowSnapshot, signal?: AbortSignal) {
      if (signal?.aborted) return Promise.reject(signal.reason);
      if (editor?.id === active.id && !stage && !ready(active)) editor = undefined;
      else clearStage();
      if (ready(active)) return Promise.resolve();
      stage = { active, generation: snapshot.generation + 1 };
      return new Promise<void>((resolve, reject) => {
        const abort = () => finish(signal?.reason);
        const timeout = setTimeout(() => finish(new Error("Conversation preparation timed out")), 12000);
        function finish(error?: unknown) {
          clearTimeout(timeout);
          signal?.removeEventListener("abort", abort);
          preparation = undefined;
          if (error != null) {
            stage = undefined;
            notify(stageListeners);
            reject(error);
          } else resolve();
        }
        preparation = { finish };
        signal?.addEventListener("abort", abort, { once: true });
        notify(stageListeners);
      });
    },
    subscribeScoped: (listener: () => void) => subscribe(scopedListeners, listener),
    publish(active: ConversationView["active"], bump: boolean, scoped: boolean) {
      if (snapshot.active === active && !bump) return false;
      snapshot = { active, generation: snapshot.generation + Number(bump) };
      const committedStage = stage?.active === active;
      if (committedStage) stage = undefined;
      notify(listeners);
      if (committedStage) notify(stageListeners);
      // A retained dock and its action targets follow the visible selection.
      // Background subscriptions (palette, notices, catalogue) can still wait.
      for (const needsDock of dockOwners.keys()) {
        if (needsDock(dock.active?.id ?? "") || needsDock(active?.id ?? "")) {
          flushDock();
          break;
        }
      }
      if (scoped && typeof requestAnimationFrame === "function" && !document.hidden) {
        if (!backgroundPending) {
          backgroundPending = true;
          requestAnimationFrame(() => setTimeout(flushBackground, 0));
        }
      } else flushBackground();
      if (scoped) notify(scopedListeners);
      return true;
    },
  };
}

export type ConversationViewStore = ReturnType<typeof createConversationView>;

const noSubscription = () => () => {};

export function useConversationViewSelection<T>(
  view: ConversationViewStore | undefined,
  select: (active: ConversationView["active"]) => T,
  fallback: T,
) {
  return useSyncExternalStore(
    view?.subscribe ?? noSubscription,
    () => (view ? select(view.getSnapshot().active) : fallback),
  );
}

export function ConversationRegion({
  view,
  children,
  render,
  background = false,
}: {
  view: ConversationViewStore;
  children?: ReactNode;
  render: (snapshot: ConversationView, children: ReactNode) => ReactNode;
  background?: boolean | "dock";
}) {
  return render(useSyncExternalStore(
    background === "dock" ? view.subscribeDock : background ? view.subscribeBackground : view.subscribe,
    background === "dock" ? view.getDock : background ? view.getBackground : view.getSnapshot,
  ), children);
}
