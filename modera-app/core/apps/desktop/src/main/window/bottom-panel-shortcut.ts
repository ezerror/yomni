import { app, BrowserWindow } from "electron";

/** Native plugin views have their own keyboard focus, outside the host DOM. */
export function installBottomPanelShortcut(mainWindows: Set<BrowserWindow>) {
  app.on("web-contents-created", (_event, contents) => {
    contents.on("before-input-event", (event, input) => {
      if (
        input.type !== "keyDown" ||
        !input.control ||
        input.meta ||
        input.alt ||
        input.shift ||
        input.isAutoRepeat ||
        input.isComposing ||
        (input.code !== "Backquote" && input.key !== "`")
      )
        return;
      const host = BrowserWindow.getFocusedWindow();
      if (
        !host ||
        !mainWindows.has(host) ||
        contents === host.webContents ||
        !contents.isFocused()
      )
        return;
      event.preventDefault();
      void host.webContents
        .executeJavaScript(
          'window.dispatchEvent(new Event("modera:toggle-bottom-panel"))',
        )
        .catch(() => {});
    });
  });
}
