import { useSyncExternalStore, type ReactNode } from "react";
import type { ConversationWorkflowSnapshot } from "@yomni/contracts/conversation-workflow";

type ConversationView = {
  active: ConversationWorkflowSnapshot | null;
  generation: number;
};

export function createConversationView() {
  let snapshot: ConversationView = { active: null, generation: 0 };
  const listeners = new Set<() => void>();
  const scopedListeners = new Set<() => void>();
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    subscribeScoped(listener: () => void) {
      scopedListeners.add(listener);
      return () => {
        scopedListeners.delete(listener);
      };
    },
    publish(active: ConversationView["active"], bump: boolean, scoped: boolean) {
      if (snapshot.active === active && !bump) return false;
      snapshot = { active, generation: snapshot.generation + Number(bump) };
      for (const listener of listeners) listener();
      if (scoped) for (const listener of scopedListeners) listener();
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
}: {
  view: ConversationViewStore;
  children?: ReactNode;
  render: (snapshot: ConversationView, children: ReactNode) => ReactNode;
}) {
  return render(useSyncExternalStore(view.subscribe, view.getSnapshot), children);
}
