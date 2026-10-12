import { expect, it, vi } from "vitest";
import type { BrowserWindow, View } from "electron";
import { placeNativeView } from "../apps/desktop/src/main/plugin-surfaces/native-view-layers";

function fixture() {
  const children: View[] = [];
  const parent = {
    isDestroyed: () => false,
    contentView: {
      children,
      addChildView(view: View, index: number) {
        const previous = children.indexOf(view);
        if (previous >= 0) children.splice(previous, 1);
        children.splice(index, 0, view);
      },
    },
  } as unknown as BrowserWindow;
  const view = () => ({ setVisible: vi.fn() }) as unknown as View;
  return { parent, children, view };
}
it("places late plugin and nested browser views below visible host overlays", () => {
  const { parent, children, view } = fixture();
  const plugin = view(),
    web = view(),
    notice = view(),
    menu = view(),
    guide = view();
  placeNativeView(parent, menu, "menu");
  placeNativeView(parent, notice, "notification");
  placeNativeView(parent, guide, "guide");
  placeNativeView(parent, web, "web");
  placeNativeView(parent, plugin, "plugin");
  expect(children).toEqual([plugin, web, notice, menu, guide]);
  for (const child of children) expect(child.setVisible).not.toHaveBeenCalled();
});
it("raising a notification or reused content cannot cover a menu or duplicate a view", () => {
  const { parent, children, view } = fixture();
  const plugin = view(),
    notice = view(),
    menu = view();
  placeNativeView(parent, plugin, "plugin");
  placeNativeView(parent, notice, "notification");
  placeNativeView(parent, menu, "menu");
  placeNativeView(parent, notice, "notification");
  placeNativeView(parent, plugin, "plugin");
  expect(children).toEqual([plugin, notice, menu]);
});
it("keeps host content below registered layers and isolates separate windows", () => {
  const first = fixture(),
    second = fixture();
  const host = first.view(),
    menu = first.view(),
    plugin = first.view();
  first.children.push(host);
  placeNativeView(first.parent, menu, "menu");
  placeNativeView(first.parent, plugin, "plugin");
  placeNativeView(second.parent, plugin, "plugin");
  expect(first.children).toEqual([host, plugin, menu]);
  expect(second.children).toEqual([plugin]);
});
