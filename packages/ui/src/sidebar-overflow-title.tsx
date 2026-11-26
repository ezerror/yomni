import { useLayoutEffect, useRef } from "react";
import { cx } from "./provider.js";

export function SidebarOverflowTitle({
  children,
  className,
}: {
  children: string;
  className?: string;
}) {
  const viewportRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const text = textRef.current;
    if (!viewport || !text) return;

    const measure = () => {
      const distance =
        text.getBoundingClientRect().width -
        viewport.getBoundingClientRect().width;
      viewport.toggleAttribute("data-overflow", distance >= 1);
      if (distance < 1) return;

      const fontSize = Number.parseFloat(getComputedStyle(text).fontSize);
      viewport.style.setProperty("--sidebar-title-distance", `${distance}px`);
      viewport.style.setProperty(
        "--sidebar-title-duration",
        `${distance / (2 * fontSize)}s`,
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(text);
    measure();
    return () => observer.disconnect();
  }, [children]);

  return (
    <span
      ref={viewportRef}
      className={cx("yomni-sidebar-overflow-title", className)}
    >
      <span className="yomni-sidebar-overflow-clip">
        <span ref={textRef} className="yomni-sidebar-overflow-text">
          {children}
        </span>
      </span>
    </span>
  );
}
