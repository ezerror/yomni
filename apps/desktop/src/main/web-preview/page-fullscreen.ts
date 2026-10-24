import type { BrowserWindow } from "electron";
import { WebContentsView } from "electron";
import { GuestPageView, type PageView } from "./guest-page-view";

/** HTML fullscreen presentation for native pages, independent of plugin identity. */
export class PageFullscreen {
  private entries = new Map<
    PageView,
    {
      parent: BrowserWindow;
      wasFullscreen: boolean;
      detach(): void;
    }
  >();
  constructor(private restore: (view: PageView) => void) {}

  enter(view: PageView, parent: BrowserWindow): void {
    if (this.entries.has(view) || parent.isDestroyed()) return;
    for (const [other, state] of this.entries)
      if (state.parent === parent) this.leave(other);
    const resize = () => this.layout(view);
    const leaveWindow = () => this.leave(view, true, false);
    this.entries.set(view, {
      parent,
      wasFullscreen: parent.isFullScreen(),
      detach: () => {
        parent.removeListener("resize", resize);
        parent.removeListener("leave-full-screen", leaveWindow);
      },
    });
    parent.on("resize", resize);
    parent.on("leave-full-screen", leaveWindow);
    if (view instanceof WebContentsView) parent.contentView.addChildView(view);
    if (view instanceof GuestPageView) view.fullscreen = true;
    parent.setFullScreen(true);
    this.layout(view);
    view.webContents.focus();
  }

  layout(view: PageView): boolean {
    const state = this.entries.get(view);
    if (!state || state.parent.isDestroyed()) return false;
    const { width, height } = state.parent.getContentBounds();
    view.setBounds({ x: 0, y: 0, width, height });
    return true;
  }

  leave(view: PageView, exitHtml = true, restoreWindow = true): void {
    const state = this.entries.get(view);
    if (!state) return;
    this.entries.delete(view);
    if (view instanceof GuestPageView) view.fullscreen = false;
    state.detach();
    if (exitHtml && !view.webContents.isDestroyed())
      void view.webContents
        .executeJavaScript(
          "if (document.fullscreenElement) document.exitFullscreen()",
        )
        .catch(() => {});
    if (restoreWindow && !state.wasFullscreen && !state.parent.isDestroyed())
      state.parent.setFullScreen(false);
    if (!state.parent.isDestroyed()) this.restore(view);
  }
}
