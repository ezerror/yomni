export interface TitlebarBackdrop {
  color: string;
  opacity: number;
}

/** Track rendered public modal backdrops, including plugin portals in open ShadowRoots. */
export function observeTitlebarBackdrops(
  changed: (backdrops: readonly TitlebarBackdrop[]) => void,
): () => void {
  const roots = new Map<Document | ShadowRoot, MutationObserver>();
  const overlays = new Set<Element>();
  const selector =
    ".yomni-dialog-overlay, dialog.yomni-dialog, dialog.yomni-image-viewer";
  let frame = 0;
  let previous = "[]";
  const refresh = () => {
    frame = 0;
    for (const [root, observer] of roots)
      if (root instanceof ShadowRoot && !root.host.isConnected) {
        observer.disconnect();
        roots.delete(root);
      }
    const backdrops: TitlebarBackdrop[] = [];
    for (const element of overlays) {
      if (!element.isConnected) {
        overlays.delete(element);
        continue;
      }
      const modal = element.matches("dialog:modal");
      if (!modal && element.matches("dialog")) continue;
      const style = getComputedStyle(element, modal ? "::backdrop" : null);
      if (style.display === "none" || style.visibility !== "visible") continue;
      if (!element.checkVisibility({ checkVisibilityCSS: true })) continue;
      if (!modal) {
        const bounds = element.getBoundingClientRect();
        // Only backdrops covering the native caption area affect its appearance.
        if (bounds.top > 0 || bounds.right < innerWidth || bounds.bottom < 36)
          continue;
      }
      backdrops.push({
        color: style.backgroundColor,
        opacity: Number(style.opacity),
      });
    }
    const signature = JSON.stringify(backdrops);
    if (signature !== previous) {
      previous = signature;
      changed(backdrops);
    }
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(refresh);
  };
  const discover = (element: Element) => {
    if (element.matches(selector)) overlays.add(element);
    if (element.shadowRoot) observe(element.shadowRoot);
    for (const child of element.children) discover(child);
  };
  const observe = (root: Document | ShadowRoot) => {
    if (roots.has(root)) return;
    const observer = new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes)
          if (node instanceof Element) discover(node);
      // Ordinary streaming content has no effect on the native caption.
      if (overlays.size) schedule();
      for (const [observed, childObserver] of roots)
        if (observed instanceof ShadowRoot && !observed.host.isConnected) {
          childObserver.disconnect();
          roots.delete(observed);
        }
    });
    roots.set(root, observer);
    observer.observe(root instanceof Document ? root.body : root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "hidden", "open", "data-state"],
    });
    for (const element of root.children) discover(element);
  };
  observe(document);
  schedule();
  return () => {
    cancelAnimationFrame(frame);
    for (const observer of roots.values()) observer.disconnect();
    roots.clear();
    overlays.clear();
  };
}
