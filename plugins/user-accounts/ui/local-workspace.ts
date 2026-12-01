import { useSyncExternalStore } from "react";

const key = "yomni.user-accounts.skip-sign-in";

function subscribe(notify: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === key || event.key === null) notify();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(key, notify);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(key, notify);
  };
}

export function useSkipSignIn() {
  return useSyncExternalStore(
    subscribe,
    () => localStorage.getItem(key) === "1",
  );
}

export function setSkipSignIn(skip: boolean) {
  if (skip) localStorage.setItem(key, "1");
  else localStorage.removeItem(key);
  window.dispatchEvent(new Event(key));
}
