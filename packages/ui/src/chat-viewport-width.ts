import { useLayoutEffect, type RefObject } from "react";

// Only the shared message scroller uses stable gutters on both edges.
// Seed hidden siblings without forcing layout. Each viewport still measures
// its own box on attachment, resize or a change to the scrollbar settings.
const messageGutters = new WeakMap<Document, {
  width?: string;
  waiting: Set<HTMLElement>;
}>();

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
    const shared = node.parentElement?.hasAttribute("data-share-viewport-width");
    let group = shared ? messageGutters.get(node.ownerDocument) : undefined;
    if (shared && !group) {
      group = { waiting: new Set() };
      messageGutters.set(node.ownerDocument, group);
    }
    if (group?.width) host.style.setProperty(property, group.width);
    else group?.waiting.add(host);
    const measure = () => {
      const width = node.clientWidth;
      // A parked viewport may have no box. Keep its last gutter so the
      // first visible frame does not temporarily take the scrollbar space.
      if (!width) return;
      let value = `${width}px`;
      group?.waiting.delete(host);
      if (group && node.offsetWidth === host.clientWidth) {
        // The scroller reserves identical gutters on both sides. Follow
        // split resizing in CSS, before ResizeObserver's next delivery.
        const gutter = node.offsetWidth - width;
        value = gutter ? `calc(100% - ${gutter}px)` : "100%";
        group.width = value;
        for (const sibling of group.waiting) sibling.style.setProperty(property, value);
        group.waiting.clear();
      }
      if (host.style.getPropertyValue(property) !== value)
        host.style.setProperty(property, value);
    };
    // The initial observer delivery runs before paint, after sibling portals
    // have attached. Reading clientWidth here would force an extra layout.
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => {
      group?.waiting.delete(host);
      observer.disconnect();
      host.style.removeProperty(property);
    };
  }, [viewport, hostSelector]);
}
