import {
  Menu,
  Tray,
  nativeTheme,
  type BrowserWindow,
  type MenuItemConstructorOptions,
} from "electron";
import type { PlatformTrayItem } from "@yomni/contracts/platform-tray";
import { appIcon } from "../window/app-icon";

/** Native tray rendering only. Labels, grouping and actions belong to the frontend. */
export class NativeTray {
  private tray: Tray | undefined;
  private readonly themeChanged = () => this.tray?.setImage(appIcon());
  private owner: BrowserWindow | undefined;
  private detach: (() => void) | undefined;
  set(
    window: BrowserWindow,
    signal: AbortSignal,
    input: { tooltip: string; menu: readonly PlatformTrayItem[] },
  ): boolean {
    signal.throwIfAborted();
    try {
      if (!this.tray) {
        this.tray = new Tray(appIcon());
        nativeTheme.on("updated", this.themeChanged);
        this.tray.on("click", () => {
          if (this.owner && !this.owner.isDestroyed())
            this.owner.webContents.send("yomni.application.tray.activate");
        });
      }
      this.detach?.();
      this.owner = window;
      const close = () => this.clear(window);
      signal.addEventListener("abort", close, { once: true });
      this.detach = () => signal.removeEventListener("abort", close);
      this.tray.setToolTip(input.tooltip);
      const item = (entry: PlatformTrayItem): MenuItemConstructorOptions => ({
        ...(entry.separator
          ? { type: "separator" as const }
          : entry.radio
            ? { type: "radio" as const }
            : entry.checked === undefined
              ? {}
              : { type: "checkbox" as const }),
        ...(entry.label === undefined ? {} : { label: entry.label }),
        ...(entry.enabled === undefined ? {} : { enabled: entry.enabled }),
        ...(entry.checked === undefined ? {} : { checked: entry.checked }),
        ...(entry.submenu ? { submenu: entry.submenu.map(item) } : {}),
        ...(entry.id
          ? {
              click: () => {
                if (!window.isDestroyed())
                  window.webContents.send("yomni.application.tray.action", {
                    id: entry.id,
                  });
              },
            }
          : {}),
      });
      this.tray.setContextMenu(Menu.buildFromTemplate(input.menu.map(item)));
      return true;
    } catch (error) {
      console.warn("Native tray is unavailable", error);
      this.clear();
      return false;
    }
  }
  clear(window?: BrowserWindow): void {
    if (window && this.owner !== window) return;
    this.detach?.();
    this.detach = undefined;
    if (this.tray) nativeTheme.removeListener("updated", this.themeChanged);
    this.tray?.destroy();
    this.tray = undefined;
    this.owner = undefined;
  }
}
