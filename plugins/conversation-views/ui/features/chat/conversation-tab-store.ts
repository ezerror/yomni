import type { ConversationTab } from "./ConversationTabs";

/** Keep tab edits local to the strips. A parked pane still needs the new
 * order before it can be presented synchronously on the next selection. */
export function createConversationTabStore() {
  let tabs: readonly ConversationTab[] = [];
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => tabs,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    update(next: readonly ConversationTab[] | ((previous: readonly ConversationTab[]) => readonly ConversationTab[])) {
      const value = typeof next === "function" ? next(tabs) : next;
      if (value === tabs) return;
      tabs = value;
      for (const listener of listeners) listener();
    },
  };
}

export type ConversationTabStore = ReturnType<typeof createConversationTabStore>;
