import { useEffect, useState } from "react";
export function useSidebarLayout() {
  const [layout, setLayout] = useState(
    () => localStorage.getItem("pal.sidebar.project-layout") ?? "projects",
  );
  useEffect(() => {
    const sync = () =>
      setLayout(
        localStorage.getItem("pal.sidebar.project-layout") ?? "projects",
      );
    window.addEventListener("pal.sidebar-layout", sync);
    return () => window.removeEventListener("pal.sidebar-layout", sync);
  }, []);
  return [
    layout,
    (next: string) => {
      localStorage.setItem("pal.sidebar.project-layout", next);
      setLayout(next);
      window.dispatchEvent(new Event("pal.sidebar-layout"));
    },
  ] as const;
}
