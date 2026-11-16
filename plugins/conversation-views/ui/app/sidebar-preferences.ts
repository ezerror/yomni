import { useEffect, useState } from "react";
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
