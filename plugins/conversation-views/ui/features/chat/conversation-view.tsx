import { useSyncExternalStore, type ReactNode } from "react";
import type { ConversationWorkflowSnapshot } from "@yomni/contracts/conversation-workflow";

export type ConversationView = {
  active: ConversationWorkflowSnapshot | null;
  generation: number;
};

export function createConversationView() {
  let snapshot: ConversationView = { active: null, generation: 0 };
  let background = snapshot;
  let stage: ConversationView | undefined;
  let preparation: { finish(error?: unknown): void } | undefined;
  let surfaceOwners = 0;
  let backgroundPending = false;
  const listeners = new Set<() => void>();
  const scopedListeners = new Set<() => void>();
  const backgroundListeners = new Set<() => void>();
  const stageListeners = new Set<() => void>();
  const readyListeners = new Set<() => void>();
  const chatReadiness = new Map<string, ConversationWorkflowSnapshot>();
  const transcripts = new Map<string, ConversationWorkflowSnapshot>();
  const statusReadiness = new Set<string>();
  const subscribe = (set: Set<() => void>, listener: () => void) => {
    set.add(listener);
    return () => { set.delete(listener); };
  };
  const notify = (set: Set<() => void>) => { for (const listener of set) listener(); };
  const ready = (active: ConversationWorkflowSnapshot) =>
    chatReadiness.get(active.id) === active && statusReadiness.has(active.id);
  function settleIfReady() {
    if (stage?.active && ready(stage.active)) preparation?.finish();
  }
  function flushBackground() {
    backgroundPending = false;
    if (background === snapshot) return;
    background = snapshot;
    notify(backgroundListeners);
  }
  function clearStage() {
    preparation?.finish(new Error("Conversation preparation cancelled"));
    if (!stage) return;
    stage = undefined;
    notify(stageListeners);
  }
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => subscribe(listeners, listener),
    getBackground: () => background,
    subscribeBackground: (listener: () => void) => subscribe(backgroundListeners, listener),
    getStage: () => stage,
    subscribeStage: (listener: () => void) => subscribe(stageListeners, listener),
    subscribeReady: (listener: () => void) => subscribe(readyListeners, listener),
    attachSurface() {
      surfaceOwners++;
      return () => {
        if (--surfaceOwners === 0) {
          clearStage();
          // The shell can keep the status bar mounted while a terminal replaces the chat.
          chatReadiness.clear();
          transcripts.clear();
        }
      };
    },
    canPrepare: () => surfaceOwners > 0,
    isReady: ready,
    canPresent: (active: ConversationWorkflowSnapshot) =>
      transcripts.get(active.id) === active || ready(active),
    getPreparedChat: (id: string) => chatReadiness.get(id),
    cancelPreparation: clearStage,
    // Only the staged snapshot may advance selection. Controls and the status
    // bar continue preparing in their own scopes before the pane is reusable.
    presentTranscript(active: ConversationWorkflowSnapshot) {
      if (!active.messages.length || (stage?.active !== active && snapshot.active !== active)) return;
      transcripts.set(active.id, active);
      if (stage?.active === active) preparation?.finish();
    },
    forgetChat(active: ConversationWorkflowSnapshot) {
      if (transcripts.get(active.id) === active) transcripts.delete(active.id);
      if (chatReadiness.get(active.id) === active) chatReadiness.delete(active.id);
    },
    settleChat(active: ConversationWorkflowSnapshot, error?: unknown) {
      if (error != null) {
        if (stage?.active === active) preparation?.finish(error);
        return;
      }
      chatReadiness.set(active.id, active);
      settleIfReady();
      if (active === snapshot.active && ready(active)) notify(readyListeners);
    },
    forgetStatus(sessionId: string) {
      statusReadiness.delete(sessionId);
    },
    settleStatus(sessionId: string, error?: unknown) {
      if (error != null) {
        if (stage?.active?.id === sessionId) preparation?.finish(error);
        return;
      }
      statusReadiness.add(sessionId);
      settleIfReady();
      if (snapshot.active?.id === sessionId && ready(snapshot.active)) notify(readyListeners);
    },
    prepare(active: ConversationWorkflowSnapshot, signal?: AbortSignal) {
      if (signal?.aborted) return Promise.reject(signal.reason);
      clearStage();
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
  background?: boolean;
}) {
  return render(useSyncExternalStore(
    background ? view.subscribeBackground : view.subscribe,
    background ? view.getBackground : view.getSnapshot,
  ), children);
}
