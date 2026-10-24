import { BrowserWindow, ipcMain } from "electron";
import type { AppUpdateService } from "./app-update-service";
export function registerAppUpdates(service: AppUpdateService) {
  const handle = (name: string, action: () => unknown) =>
    ipcMain.handle(`app-updates:${name}`, (event, ...args: unknown[]) => {
      const window = BrowserWindow.fromWebContents(event.sender);
      if (
        !window ||
        event.senderFrame !== event.sender.mainFrame ||
        !/^(file:|http:\/\/(localhost|127\.0\.0\.1)(:|\/))/.test(
          event.sender.getURL(),
        ) ||
        args.length
      )
        throw new Error("Host update request required");
      return action();
    });
  handle("snapshot", () => service.snapshot());
  handle("check", () => service.check());
  handle("download", () => service.download());
  handle("cancel", () => service.cancel());
  handle("install", () => service.install());
  service.onChanged((state) => {
    for (const window of BrowserWindow.getAllWindows())
      if (!window.isDestroyed())
        window.webContents.send("app-updates:changed", state);
  });
}
