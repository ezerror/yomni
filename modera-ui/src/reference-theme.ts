import { useSyncExternalStore } from "react";
import { useUi } from "./provider.js";

const subscribe = (notify: () => void) => {
  const query = window.matchMedia("(prefers-color-scheme: dark)");
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
};
const snapshot = () =>
  window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
export function useReferenceTheme() {
  const { theme } = useUi();
  const system = useSyncExternalStore(subscribe, snapshot, () => "light");
  return theme === "system" ? system : theme;
}
