import {
  findNativeWindow,
  withNativeWindow,
} from "../platform/native-window-context";
import {
  BrowserWindow,
  ipcMain,
  screen,
  session,
  type IpcMainEvent,
} from "electron";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type {
  PluginDesktopWindow,
  PluginDesktopWindowOptions,
} from "@yomni/contracts";
import {
  desktopDocument,
  validateDesktopMessage,
  validateDesktopWindow,
} from "./policy";

interface Entry {
  owner: string;
  id: string;
  window: BrowserWindow;
  app: boolean;
  origin?: BrowserWindow;
  interactive: boolean;
  drag?: { x: number; y: number };
  listeners: Set<(message: unknown) => void>;
  dispose(): void;
}

export class DesktopWindowService {
  private readonly entries = new Set<Entry>();
  private readonly receive = (
    event: IpcMainEvent,
    operation: unknown,
    value: unknown,
  ) => {
    const entry = [...this.entries].find(
      (item) => item.window.webContents === event.sender,
    );
    if (!entry || event.senderFrame !== event.sender.mainFrame) return;
    if (operation === "message") {
      try {
        validateDesktopMessage(value);
      } catch {
        return;
      }
      for (const listener of entry.listeners) {
        try {
          const origin = entry.origin;
          if (origin) {
            if (!origin.isDestroyed())
              withNativeWindow(origin, () => listener(value));
          } else listener(value);
        } catch (error) {
          console.warn("Desktop window listener failed", error);
        }
      }
    } else if (entry.app) {
      if (operation === "close") entry.dispose();
    } else if (operation === "interactive" && typeof value === "boolean") {
      entry.interactive = value;
      if (!entry.drag)
        entry.window.setIgnoreMouseEvents(!value, { forward: true });
    } else if (operation === "beginDrag" && entry.interactive) {
      const cursor = screen.getCursorScreenPoint();
      const bounds = entry.window.getBounds();
      entry.drag = { x: cursor.x - bounds.x, y: cursor.y - bounds.y };
    } else if (operation === "endDrag") {
      delete entry.drag;
      entry.window.setIgnoreMouseEvents(!entry.interactive, { forward: true });
    } else if (operation === "close") entry.dispose();
  };

  constructor() {
    ipcMain.on("desktop-window:command", this.receive);
  }

  owns(window: BrowserWindow): boolean {
    return [...this.entries].some((entry) => entry.window === window);
  }

  async open(
    owner: string,
    options: PluginDesktopWindowOptions,
    signal: AbortSignal,
  ): Promise<PluginDesktopWindow> {
    signal.throwIfAborted();
    validateDesktopWindow(options);
    for (const entry of this.entries)
      if (entry.owner === owner && entry.id === options.id) entry.dispose();
    if (
      [...this.entries].filter((entry) => entry.owner === owner).length >= 2 ||
      this.entries.size >= 8
    )
      throw new Error("Desktop window limit reached");
    const partition = session.fromPartition(`desktop-window-${randomUUID()}`);
    partition.setPermissionRequestHandler((_web, _permission, callback) =>
      callback(false),
    );
    partition.setPermissionCheckHandler(() => false);
    partition.on("will-download", (event) => event.preventDefault());
    partition.webRequest.onBeforeRequest((details, callback) =>
      callback({ cancel: !details.url.startsWith("data:") }),
    );
    const area = screen.getPrimaryDisplay().workArea;
    const app = options.presentation === "app";
    // Only the host can bind an app to the window that opened it.
    const origin = app ? findNativeWindow() : undefined;
    const window = new BrowserWindow({
      title: options.title,
      width: options.width,
      height: options.height,
      x: area.x + Math.max(0, area.width - options.width - 24),
      y: area.y + Math.max(0, area.height - options.height - 24),
      show: false,
      transparent: !app,
      ...(app ? { autoHideMenuBar: true } : { backgroundColor: "#00000000" }),
      frame: app,
      resizable: app,
      minimizable: app,
      maximizable: app,
      fullscreenable: false,
      alwaysOnTop: !app,
      skipTaskbar: !app,
      focusable: app,
      hasShadow: app,
      webPreferences: {
        preload: join(__dirname, "../preload/desktop-window.cjs"),
        session: partition,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        devTools: false,
        spellcheck: false,
        backgroundThrottling: true,
        navigateOnDragDrop: false,
      },
    });
    if (!app) window.setIgnoreMouseEvents(true, { forward: true });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.webContents.on("will-frame-navigate", (event) =>
      event.preventDefault(),
    );
    window.webContents.on("will-attach-webview", (event) =>
      event.preventDefault(),
    );
    let timer: ReturnType<typeof setInterval> | undefined;
    const entry: Entry = {
      owner,
      ...(origin ? { origin } : {}),
      id: options.id,
      window,
      app,
      interactive: app,
      listeners: new Set(),
      dispose: () => {
        if (!this.entries.delete(entry)) return;
        if (timer) clearInterval(timer);
        signal.removeEventListener("abort", entry.dispose);
        origin?.removeListener("closed", entry.dispose);
        entry.listeners.clear();
        if (!window.isDestroyed()) window.destroy();
      },
    };
    this.entries.add(entry);
    origin?.once("closed", entry.dispose);
    signal.addEventListener("abort", entry.dispose, { once: true });
    window.once("closed", entry.dispose);
    window.webContents.once("render-process-gone", entry.dispose);
    try {
      await window.loadURL(
        `data:text/html;charset=utf-8,${encodeURIComponent(desktopDocument(options.html, app))}`,
      );
      signal.throwIfAborted();
      if (window.isDestroyed())
        throw new Error("Desktop window closed during loading");
      if (app) window.show();
      else window.showInactive();
      if (!app)
        timer = setInterval(() => {
          if (window.isDestroyed()) return entry.dispose();
          const point = screen.getCursorScreenPoint();
          const bounds = window.getBounds();
          if (entry.drag) {
            const workArea = screen.getDisplayNearestPoint(point).workArea;
            window.setPosition(
              Math.round(
                Math.max(
                  workArea.x,
                  Math.min(
                    point.x - entry.drag.x,
                    workArea.x + Math.max(0, workArea.width - bounds.width),
                  ),
                ),
              ),
              Math.round(
                Math.max(
                  workArea.y,
                  Math.min(
                    point.y - entry.drag.y,
                    workArea.y + Math.max(0, workArea.height - bounds.height),
                  ),
                ),
              ),
            );
          }
          const current = window.getBounds();
          window.webContents.send("desktop-window:pointer", {
            x: point.x - current.x,
            y: point.y - current.y,
          });
        }, 33);
    } catch (error) {
      entry.dispose();
      throw error;
    }
    const check = () => {
      signal.throwIfAborted();
      if (!this.entries.has(entry)) throw new Error("Desktop window closed");
    };
    return {
      update: async (data) => {
        check();
        validateDesktopMessage(data, 30 * 1024 * 1024);
        window.webContents.send("desktop-window:data", data);
      },
      close: async () => entry.dispose(),
      onMessage: (listener) => {
        check();
        entry.listeners.add(listener);
        return () => {
          entry.listeners.delete(listener);
        };
      },
    };
  }

  closeAll(): void {
    for (const entry of [...this.entries]) entry.dispose();
  }
  dispose(): void {
    this.closeAll();
    ipcMain.removeListener("desktop-window:command", this.receive);
  }
}
