import { useLayoutEffect, useRef, type ReactNode } from "react";

export function SidebarRowStatus({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const status = ref.current;
    const row = status?.parentElement;
    if (!status || !row) return;
    const measure = () =>
      row.style.setProperty(
        "--sidebar-status-width",
        `${status.getBoundingClientRect().width + 5}px`,
      );
    const observer = new ResizeObserver(measure);
    observer.observe(status);
    measure();
    return () => {
      observer.disconnect();
      row.style.removeProperty("--sidebar-status-width");
    };
  }, []);
  return (
    <div ref={ref} className="sidebar-row-status">
      {children}
    </div>
  );
}
