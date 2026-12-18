import { useLayoutEffect, type RefObject } from "react";

/** Share the scroll viewport's usable width with its sibling composer. */
export function useChatViewportWidth(
  viewport: RefObject<HTMLElement | null>,
  hostSelector: string | null = ".yomni-chat-app-main",
) {
  useLayoutEffect(() => {
    if (!hostSelector) return;
    const node = viewport.current;
    const host = node?.closest<HTMLElement>(hostSelector);
    if (!node || !host) return;
    const property = "--yomni-chat-stage-width";
    const measure = () => {
      const width = node.clientWidth;
      if (width) host.style.setProperty(property, `${width}px`);
      else host.style.removeProperty(property);
    };
    // The initial observer delivery runs before paint, after sibling portals
    // have attached. Reading clientWidth here would force an extra layout.
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => {
      observer.disconnect();
      host.style.removeProperty(property);
    };
  }, [viewport, hostSelector]);
}
