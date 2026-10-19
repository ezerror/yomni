import { BrowserWindow, nativeTheme } from "electron";
import type { PageView } from "./guest-page-view";
import { pageFindContent } from "./page-find-content";
import type { PageContainer } from "./page-containers";

/** Trusted host chrome in its own small native window, above native page content. */
export class PageFind {
  private current:
    | {
        view: PageView;
        window: BrowserWindow;
        detach(): void;
        position(): void;
      }
    | undefined;
  open(
    view: PageView,
    owner: PageContainer,
    assert: () => void,
    dark = nativeTheme.shouldUseDarkColors,
  ) {
    assert();
    if (this.current?.view === view) {
      this.current.window.focus();
      void this.current.window.webContents
        .executeJavaScript(
          'document.getElementById("query").focus();document.getElementById("query").select()',
        )
        .catch(() => {});
      return;
    }
    this.close();
    const popup = new BrowserWindow({
      parent: owner.parent,
      width: 370,
      height: 58,
      frame: false,
      show: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      backgroundColor: dark ? "#25262a" : "#ffffff",
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
      },
    });
    const position = () => {
      if (popup.isDestroyed() || owner.parent.isDestroyed()) return;
      const area = owner.parent.getContentBounds(),
        box = view.getBounds();
      const width = Math.min(370, box.width);
      popup.setBounds({
        x: area.x + box.x + box.width - width - 8,
        y: area.y + box.y + 8,
        width,
        height: 58,
      });
    };
    let requestId = 0;
    const result = (_event: Electron.Event, value: Electron.Result) => {
      if (!popup.isDestroyed() && value.requestId === requestId)
        void popup.webContents
          .executeJavaScript(
            `document.getElementById("count").textContent=${JSON.stringify(`${value.activeMatchOrdinal}/${value.matches}`)}`,
          )
          .catch(() => {});
    };
    const run = (url: string) => {
      if (!url.startsWith("modera-find://action/")) return;
      try {
        assert();
        const data = new URL(url),
          action = data.searchParams.get("action"),
          query = (data.searchParams.get("q") ?? "").slice(0, 1000);
        if (action === "close") {
          this.close();
          if (!view.webContents.isDestroyed()) view.webContents.focus();
          return;
        }
        if (!query) {
          requestId = 0;
          view.webContents.stopFindInPage("clearSelection");
        } else
          requestId = view.webContents.findInPage(query, {
            forward: action !== "previous",
            findNext: action === "next" || action === "previous",
          });
      } catch {
        this.close();
      }
    };
    popup.webContents.on("will-navigate", (event, url) => {
      event.preventDefault();
      run(url);
    });
    popup.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    popup.webContents.on("will-attach-webview", (event) =>
      event.preventDefault(),
    );
    view.webContents.on("found-in-page", result);
    owner.parent.on("move", position);
    owner.parent.on("resize", position);
    const close = () => this.close(view);
    owner.parent.on("closed", close);
    this.current = {
      view,
      window: popup,
      position,
      detach: () => {
        view.webContents.removeListener("found-in-page", result);
        owner.parent.removeListener("move", position);
        owner.parent.removeListener("resize", position);
        owner.parent.removeListener("closed", close);
      },
    };
    popup.on("closed", () => {
      if (this.current?.window === popup) this.close(view);
    });
    const html = pageFindContent(owner.request.locale, dark);
    void popup
      .loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html))
      .then(() => {
        try {
          assert();
          if (!popup.isDestroyed() && this.current?.window === popup) {
            position();
            popup.show();
          }
        } catch {
          this.close(view);
        }
      })
      .catch(() => this.close(view));
  }
  layout(view: PageView) {
    if (this.current?.view === view) this.current.position();
  }
  close(view?: PageView) {
    const state = this.current;
    if (!state || (view && state.view !== view)) return;
    this.current = undefined;
    state.detach();
    if (!state.view.webContents.isDestroyed())
      state.view.webContents.stopFindInPage("clearSelection");
    if (!state.window.isDestroyed()) state.window.destroy();
  }
}
