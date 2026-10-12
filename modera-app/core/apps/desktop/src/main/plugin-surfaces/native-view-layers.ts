import type { BrowserWindow, View } from "electron";

const ranks = { plugin: 10, web: 20, notification: 30, menu: 40, guide: 50 };
const layers = new WeakMap<View, number>();

/** Keep native content below host overlays, regardless of mount or refresh order. */
export function placeNativeView(
  parent: BrowserWindow,
  view: View,
  layer: keyof typeof ranks,
): void {
  if (parent.isDestroyed()) return;
  layers.set(view, ranks[layer]);
  const siblings = parent.contentView.children.filter(
    (child) => child !== view,
  );
  const index = siblings.findIndex(
    (child) => (layers.get(child) ?? 0) > ranks[layer],
  );
  parent.contentView.addChildView(view, index < 0 ? siblings.length : index);
}
