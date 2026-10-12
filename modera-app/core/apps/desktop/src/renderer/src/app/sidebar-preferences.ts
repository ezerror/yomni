import { useEffect, useState } from "react";
export function useSidebarLayout() {
  const [layout, setLayout] = useState(
    () => localStorage.getItem("modera.sidebar.project-layout") ?? "projects",
  );
  useEffect(() => {
    const sync = () =>
      setLayout(
        localStorage.getItem("modera.sidebar.project-layout") ?? "projects",
      );
    window.addEventListener("modera:sidebar-layout", sync);
    return () => window.removeEventListener("modera:sidebar-layout", sync);
  }, []);
  return [
    layout,
    (next: string) => {
      localStorage.setItem("modera.sidebar.project-layout", next);
      setLayout(next);
      window.dispatchEvent(new Event("modera:sidebar-layout"));
    },
  ] as const;
}
