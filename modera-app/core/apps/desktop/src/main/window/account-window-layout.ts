import { screen, type BrowserWindow, type Rectangle } from "electron";
import type { AccountSession } from "@modera/contracts";

interface WindowLayout {
  signedIn: boolean;
  workspace: Rectangle;
  maximized: boolean;
  fullScreen: boolean;
}

/** Keeps authentication sizing separate from the user's workspace geometry. */
export class AccountWindowLayout {
  private readonly layouts = new WeakMap<BrowserWindow, WindowLayout>();

  apply(window: BrowserWindow, session: AccountSession): void {
    if (window.isDestroyed()) return;
    const signedIn = !!session.user;
    const previous = this.layouts.get(window);
    if (previous?.signedIn === signedIn) return;

    const layout: WindowLayout = previous ?? {
      signedIn: true,
      workspace: window.getNormalBounds(),
      maximized: window.isMaximized(),
      fullScreen: window.isFullScreen(),
    };
    this.layouts.set(window, layout);
    layout.signedIn = signedIn;
    if (signedIn) {
      if (!previous) return;
      if (window.isFullScreen()) window.setFullScreen(false);
      if (window.isMaximized()) window.unmaximize();
      const bounds = this.fit(layout.workspace);
      window.setMinimumSize(
        Math.min(880, bounds.width),
        Math.min(600, bounds.height),
      );
      window.setBounds(bounds);
      if (layout.maximized) window.maximize();
      if (layout.fullScreen) window.setFullScreen(true);
      return;
    }

    layout.workspace = window.getNormalBounds();
    layout.maximized = window.isMaximized();
    layout.fullScreen = window.isFullScreen();
    if (layout.fullScreen) window.setFullScreen(false);
    if (layout.maximized) window.unmaximize();
    const area = screen.getDisplayMatching(layout.workspace).workArea;
    const width = Math.min(800, area.width);
    const height = Math.min(session.setupRequired ? 640 : 560, area.height);
    window.setMinimumSize(Math.min(640, width), Math.min(480, height));
    window.setBounds({
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + (area.height - height) / 2),
      width,
      height,
    });
  }

  private fit(bounds: Rectangle): Rectangle {
    const area = screen.getDisplayMatching(bounds).workArea;
    const width = Math.min(bounds.width, area.width);
    const height = Math.min(bounds.height, area.height);
    return {
      width,
      height,
      x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
      y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)),
    };
  }
}
