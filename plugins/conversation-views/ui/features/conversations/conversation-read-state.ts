import { useEffect, useSyncExternalStore } from "react";
import { runApi } from "../../app/run-api";
const key = "yomni.conversations.unread";
let unread: ReadonlySet<string> = new Set<string>();
try {
  const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
  if (Array.isArray(saved))
    unread = new Set(
      saved.filter((id): id is string => typeof id === "string"),
    );
} catch {
  /* Invalid saved preferences start empty. */
}
const listeners = new Set<() => void>();
export function setConversationUnread(ids: readonly string[], value: boolean) {
  const next = new Set(unread);
  for (const id of ids) {
    if (value) next.add(id);
    else next.delete(id);
  }
  if (next.size === unread.size && [...next].every((id) => unread.has(id)))
    return;
  unread = next;
  localStorage.setItem(key, JSON.stringify([...next]));
  listeners.forEach((listener) => listener());
}
export function useConversationUnread() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => unread,
  );
}
export function useConversationReadTracking(visibleId: string | undefined) {
  useEffect(() => {
    const read = () => {
      if (
        visibleId &&
        document.visibilityState === "visible" &&
        document.hasFocus()
      )
        setConversationUnread([visibleId], false);
    };
    read();
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", read);
    const off = runApi.onEvent((event) => {
      if (event.type !== "run.completed") return;
      setConversationUnread(
        [event.sessionId],
        !(
          event.sessionId === visibleId &&
          document.visibilityState === "visible" &&
          document.hasFocus()
        ),
      );
    });
    return () => {
      off();
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, [visibleId]);
}

let selection: ReadonlySet<import("@yomni/contracts").SessionId> = new Set();
const selectionListeners = new Set<() => void>();
export let conversationSelectionAnchor: string | undefined;
export let conversationSelectionAnchorElement: HTMLButtonElement | undefined;
export function setConversationSelectionAnchor(
  id: string,
  element?: HTMLButtonElement,
) {
  conversationSelectionAnchor = id;
  conversationSelectionAnchorElement = element;
}
export function useConversationSelection() {
  const selected = useSyncExternalStore(
    (listener) => {
      selectionListeners.add(listener);
      return () => {
        selectionListeners.delete(listener);
      };
    },
    () => selection,
  );
  const setSelected = (
    value:
      | ReadonlySet<import("@yomni/contracts").SessionId>
      | ((
          previous: ReadonlySet<import("@yomni/contracts").SessionId>,
        ) => ReadonlySet<import("@yomni/contracts").SessionId>),
  ) => {
    const next = typeof value === "function" ? value(selection) : value;
    if (next === selection || (next.size === 0 && selection.size === 0)) return;
    selection = next;
    selectionListeners.forEach((listener) => listener());
  };
  return [selected, setSelected] as const;
}
