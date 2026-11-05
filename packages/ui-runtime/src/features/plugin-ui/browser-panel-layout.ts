type Bounds = {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
};
type Rectangle = Omit<Bounds, "visible">;

function parentElement(element: Element): Element | null {
  return (
    element.parentElement ?? (element.getRootNode() as ShadowRoot).host ?? null
  );
}

/** Follow the displayed panel through host-renderer ShadowRoots and scrollports. */
export function browserPanelAncestors(element: Element): Element[] {
  const result: Element[] = [];
  for (
    let parent = parentElement(element);
    parent;
    parent = parentElement(parent)
  )
    result.push(parent);
  return result;
}

export function browserPanelClip(element: HTMLElement): Rectangle {
  const view = element.ownerDocument.defaultView!;
  let left = 0,
    top = 0,
    right = view.innerWidth,
    bottom = view.innerHeight;
  for (const parent of browserPanelAncestors(element)) {
    const style = view.getComputedStyle(parent);
    const rect = parent.getBoundingClientRect();
    // client dimensions exclude borders and scrollbars; preserve CSS zoom/scale.
    const scaleX = rect.width / (parent as HTMLElement).offsetWidth || 1;
    const scaleY = rect.height / (parent as HTMLElement).offsetHeight || 1;
    if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) {
      const x = rect.x + parent.clientLeft * scaleX;
      left = Math.max(left, x);
      right = Math.min(right, x + parent.clientWidth * scaleX);
    }
    if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
      const y = rect.y + parent.clientTop * scaleY;
      top = Math.max(top, y);
      bottom = Math.min(bottom, y + parent.clientHeight * scaleY);
    }
  }
  return {
    x: left,
    y: top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

/** Round inward and clip cached page geometry after a panel resize or tab switch. */
export function browserPanelLayout(
  bounds: Bounds,
  rect: Rectangle,
  clip: Rectangle = rect,
) {
  const x = Math.ceil(Math.max(rect.x, clip.x));
  const y = Math.ceil(Math.max(rect.y, clip.y));
  const rightEdge = Math.floor(
    Math.min(rect.x + rect.width, clip.x + clip.width),
  );
  const bottomEdge = Math.floor(
    Math.min(rect.y + rect.height, clip.y + clip.height),
  );
  const width = Math.max(0, rightEdge - x);
  const height = Math.max(0, bottomEdge - y);
  // Viewport input stays relative to the original panel, even when its visible
  // frame starts farther inside the window or a scrolling ancestor.
  const left = Math.max(x, Math.ceil(rect.x + bounds.x));
  const top = Math.max(y, Math.ceil(rect.y + bounds.y));
  const right = Math.min(
    rightEdge,
    Math.floor(rect.x + bounds.x + bounds.width),
  );
  const bottom = Math.min(
    bottomEdge,
    Math.floor(rect.y + bounds.y + bounds.height),
  );
  const pageWidth = Math.max(0, right - left);
  const pageHeight = Math.max(0, bottom - top);
  const visible = bounds.visible && pageWidth > 0 && pageHeight > 0;
  return {
    frame: { x, y, width, height, visible },
    bounds: {
      x: left,
      y: top,
      width: pageWidth,
      height: pageHeight,
      visible,
    },
  };
}
