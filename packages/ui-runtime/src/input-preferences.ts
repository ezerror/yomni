import { useSyncExternalStore } from "react";
import { preferenceKey } from "./theme/preference-storage";

export const defaultInputPreferences = {
  newChat: "Ctrl+N",
  palette: "Ctrl+K",
  sidebar: "Ctrl+B",
  settings: "Ctrl+,",
  send: "Enter",
  voice: true,
  follow: true,
  collapse: true,
  tools: true,
  drafts: true,
};
export type InputPreferences = typeof defaultInputPreferences;
export type WindowBinding = "newChat" | "palette" | "sidebar" | "settings";
export const windowBindings: WindowBinding[] = [
  "newChat",
  "palette",
  "sidebar",
  "settings",
];
const key = preferenceKey("inputPreferences");
const eventName = "yomni.input-preferences-changed";
const reserved = new Set([
  "Ctrl+P",
  "Ctrl+Shift+P",
  "Ctrl+R",
  "Ctrl+Y",
  "Ctrl+A",
  "Ctrl+Z",
  "Ctrl+X",
  "Ctrl+C",
  "Ctrl+V",
  "Ctrl+W",
  "Ctrl+F",
  "Ctrl+T",
  "Ctrl+L",
  "Ctrl+S",
  "Ctrl+O",
  "Ctrl+Shift+Z",
]);
export function validWindowBinding(value: string) {
  return (
    /^Ctrl\+(Alt\+)?(Shift\+)?[A-Z0-9,]$/.test(value) && !reserved.has(value)
  );
}
export function keyChord(
  e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">,
) {
  return [
    e.ctrlKey || e.metaKey ? "Ctrl" : "",
    e.altKey ? "Alt" : "",
    e.shiftKey ? "Shift" : "",
    e.key.length === 1 ? e.key.toUpperCase() : e.key,
  ]
    .filter(Boolean)
    .join("+");
}
export function parseInputPreferences(raw: string | null) {
  const defaults = defaultInputPreferences;
  if (!raw) return defaults;
  try {
    const data = JSON.parse(raw);
    const next = { ...defaults };
    for (const k of windowBindings)
      if (typeof data[k] === "string" && validWindowBinding(data[k]))
        next[k] = data[k];
    if (
      new Set(windowBindings.map((k) => next[k])).size !== windowBindings.length
    )
      for (const k of windowBindings) next[k] = defaults[k];
    for (const k of ["voice", "follow", "collapse", "tools", "drafts"] as const)
      if (typeof data[k] === "boolean") next[k] = data[k];
    if (data.send === "Ctrl+Enter") next.send = data.send;
    return next;
  } catch {
    return defaults;
  }
}
let last: string | null = null;
let current = defaultInputPreferences;
export function readInputPreferences() {
  try {
    const raw = localStorage.getItem(key);
    if (raw !== last) {
      last = raw;
      current = parseInputPreferences(raw);
    }
    return current;
  } catch {
    return defaultInputPreferences;
  }
}
export function saveInputPreferences(patch: Partial<InputPreferences>) {
  localStorage.setItem(
    key,
    JSON.stringify({ ...readInputPreferences(), ...patch }),
  );
  window.dispatchEvent(new Event(eventName));
}
function subscribe(fn: () => void) {
  window.addEventListener(eventName, fn);
  window.addEventListener("storage", fn);
  return () => {
    window.removeEventListener(eventName, fn);
    window.removeEventListener("storage", fn);
  };
}
export function useInputPreferences() {
  return useSyncExternalStore(
    subscribe,
    readInputPreferences,
    () => defaultInputPreferences,
  );
}
export function matchesSend(
  e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">,
  send: string,
) {
  return (
    e.key === "Enter" &&
    !e.shiftKey &&
    !e.altKey &&
    (e.ctrlKey || e.metaKey) === (send === "Ctrl+Enter")
  );
}
