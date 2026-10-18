import type { BrowserWindow, WebContentsView } from "electron";

/** HTML fullscreen presentation for native pages, independent of plugin identity. */
export class PageFullscreen {
  private entries = new Map<
    WebContentsView,
    {
      parent: BrowserWindow;
      wasFullscreen: boolean;
      detach(): void;
    }
  >();
  constructor(private restore: (view: WebContentsView) => void) {}

  enter(view: WebContentsView, parent: BrowserWindow): void {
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
    parent.contentView.addChildView(view);
    parent.setFullScreen(true);
    this.layout(view);
    view.webContents.focus();
  }

  layout(view: WebContentsView): boolean {
    const state = this.entries.get(view);
    if (!state || state.parent.isDestroyed()) return false;
    const { width, height } = state.parent.getContentBounds();
    view.setBounds({ x: 0, y: 0, width, height });
    return true;
  }

  leave(view: WebContentsView, exitHtml = true, restoreWindow = true): void {
    const state = this.entries.get(view);
    if (!state) return;
    this.entries.delete(view);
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
