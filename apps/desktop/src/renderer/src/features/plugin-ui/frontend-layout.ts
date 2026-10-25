import type {
  PluginSurfaceBounds,
  PluginSurfaceTheme,
} from "@anypal/contracts";

export function frontendBounds(
  element: HTMLElement,
  theme: PluginSurfaceTheme,
  ownedOverlay?: HTMLElement,
): PluginSurfaceBounds {
  const rect = element.getBoundingClientRect();
  const x = Math.ceil(rect.x),
    y = Math.ceil(rect.y),
    width = Math.max(0, Math.floor(rect.right) - x),
    height = Math.max(0, Math.floor(rect.bottom) - y);
  let visible =
    width > 0 &&
    height > 0 &&
    x >= 0 &&
    y >= 0 &&
    x + width <= innerWidth &&
    y + height <= innerHeight;
  // Native child views can steal pointer capture from the host resize handle.
  visible &&= !element.closest('[data-panel-resizing="true"]');
  // 原生视图在 DOM 之上：任何遮挡、滚动裁切都应隐藏它，而不是覆盖主体控件。
  for (
    let parent = element.parentElement;
    visible && parent;
    parent = parent.parentElement
  ) {
    const style = getComputedStyle(parent);
    const bounds = parent.getBoundingClientRect();
    if (
      /(auto|scroll|hidden|clip)/.test(style.overflowY) &&
      (y < bounds.top || y + height > bounds.bottom)
    )
      visible = false;
    if (
      /(auto|scroll|hidden|clip)/.test(style.overflowX) &&
      (x < bounds.left || x + width > bounds.right)
    )
      visible = false;
  }
  const intersects = (other: DOMRect) =>
    other.width > 0 &&
    other.height > 0 &&
    rect.left < other.right &&
    rect.right > other.left &&
    rect.top < other.bottom &&
    rect.bottom > other.top;
  if (visible)
    for (const overlay of document.querySelectorAll(
      'dialog[open], [role="dialog"], [role="menu"], [aria-modal="true"]',
    )) {
      if (overlay.contains(element)) continue;
      // A modal backdrop covers the whole host, even when its dialog box is small.
      if (
        overlay.matches?.('dialog:modal, [aria-modal="true"]') ||
        intersects(overlay.getBoundingClientRect())
      )
        visible = false;
    }
  const points = [
    [x + 10, y + 10],
    [x + width - 10, y + height - 10],
    [x + width / 2, y + height / 2],
  ];
  visible &&= points.every(([px, py]) => {
    const top = document.elementFromPoint(px!, py!);
    return (
      top === element ||
      !!(top && (element.contains(top) || ownedOverlay?.contains(top)))
    );
  });
  return {
    ...(theme.pluginId ? { themePluginId: theme.pluginId } : {}),
    ...(theme.components ? { components: theme.components } : {}),
    mode: theme.mode,
    accent: theme.accent,
    colors: theme.colors,
    x: Math.max(0, x),
    y: Math.max(0, y),
    width: Math.max(0, width),
    height: Math.max(0, height),
    visible,
  };
}
