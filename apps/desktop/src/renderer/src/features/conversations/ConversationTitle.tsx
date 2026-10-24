import { useLayoutEffect, useRef } from "react";

export function ConversationTitle({
  title,
}: {
  readonly title: string;
}): React.JSX.Element {
  const viewport = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const host = viewport.current;
    const label = text.current;
    if (!host || !label) return;
    const measure = () => {
      const overflow = Math.max(0, label.scrollWidth - host.clientWidth);
      // Hover controls overlay the final 52px without changing the row layout.
      const travel = Math.max(0, label.scrollWidth - host.clientWidth + 52);
      host.dataset.overflow = String(overflow > 0);
      host.dataset.scrollable = String(travel > 0);
      host.style.setProperty("--title-travel", String(-travel) + "px");
      host.style.setProperty(
        "--title-duration",
        String(Math.max(4, travel / 24 + 3)) + "s",
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    observer.observe(label);
    measure();
    return () => observer.disconnect();
  }, [title]);
  return (
    <span ref={viewport} className="conversation-row-title">
      <span ref={text} className="conversation-title-text">
        {title}
      </span>
    </span>
  );
}
