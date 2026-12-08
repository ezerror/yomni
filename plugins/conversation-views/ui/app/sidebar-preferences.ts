import { useEffect, useState } from "react";

export function useSidebarConversationStyle() {
  const key = "yomni.sidebar.conversation-style";
  const [style, setStyle] = useState(() =>
    localStorage.getItem(key) === "cards" ? "cards" : "classic",
  );
  return [
    style,
    (next: "classic" | "cards") => {
      localStorage.setItem(key, next);
      setStyle(next);
    },
  ] as const;
}

export function useSidebarLayout() {
  const [layout, setLayout] = useState(
    () => localStorage.getItem("yomni.sidebar.project-layout") ?? "projects",
  );
  useEffect(() => {
    const sync = () =>
      setLayout(
        localStorage.getItem("yomni.sidebar.project-layout") ?? "projects",
      );
    window.addEventListener("yomni.sidebar-layout", sync);
    return () => window.removeEventListener("yomni.sidebar-layout", sync);
  }, []);
  return [
    layout,
    (next: string) => {
      localStorage.setItem("yomni.sidebar.project-layout", next);
      setLayout(next);
      window.dispatchEvent(new Event("yomni.sidebar-layout"));
    },
  ] as const;
}
