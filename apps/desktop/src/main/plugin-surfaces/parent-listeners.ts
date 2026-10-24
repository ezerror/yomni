import type { BrowserWindow, WebContents } from "electron";

type ParentBinding = { guests: Set<() => void>; detach: () => void };
const parents = new WeakMap<BrowserWindow, ParentBinding>();

/** BrowserWindow.webContents throws after native destruction; capture it while alive. */
export function bindSurfaceParent(
  parent: BrowserWindow,
  guest: WebContents,
  close: () => void,
): void {
  let binding = parents.get(parent);
  if (!binding) {
    const contents = parent.webContents;
    const guests = new Set<() => void>();
    const closeAll = () => {
      // Closing a guest may synchronously remove it from this collection.
      for (const callback of [...guests]) if (guests.has(callback)) callback();
    };
    const navigating = (
      _event: unknown,
      _url: string,
      _inPlace: boolean,
      mainFrame: boolean,
    ) => {
      if (mainFrame) closeAll();
    };
    binding = {
      guests,
      detach: () => {
        parent.removeListener("closed", closeAll);
        contents.removeListener("did-start-navigation", navigating);
        contents.removeListener("render-process-gone", closeAll);
        parents.delete(parent);
      },
    };
    parents.set(parent, binding);
    parent.once("closed", closeAll);
    contents.on("did-start-navigation", navigating);
    contents.on("render-process-gone", closeAll);
  }
  const shared = binding;
  // A distinct wrapper also supports guests using the same close callback.
  const callback = () => close();
  shared.guests.add(callback);
  guest.once("destroyed", () => {
    shared.guests.delete(callback);
    // Listener removal needs no live native window or webContents.
    if (!shared.guests.size) shared.detach();
  });
}
