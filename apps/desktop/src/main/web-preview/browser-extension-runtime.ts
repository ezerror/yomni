import { BrowserWindow, type Session, type WebContents } from "electron";
import { ElectronChromeExtensions } from "electron-chrome-extensions";
type ExtensionTabOptions = Parameters<
  NonNullable<ConstructorParameters<typeof ElectronChromeExtensions>[0]["createTab"]>
>[0];

interface RuntimeHost {
  createTab(
    details: ExtensionTabOptions,
  ): Promise<[WebContents, BrowserWindow]>;
  selectTab(contents: WebContents): void;
  removeTab(contents: WebContents): void;
  assert(): void;
  url(value: string): string;
}

/** One GPL compatibility runtime per persistent owner session. */
export class BrowserExtensionRuntime {
  readonly extensions: ElectronChromeExtensions;
  private readonly windows = new Set<BrowserWindow>();
  constructor(session: Session, host: RuntimeHost) {
    this.extensions = new ElectronChromeExtensions({
      license: "GPL-3.0",
      session,
      createTab: (details) => host.createTab(details),
      selectTab: (contents) => host.selectTab(contents),
      removeTab: (contents) => {
        const window = [...this.windows].find(
          (entry) => entry.webContents === contents,
        );
        if (window) window.close();
        else host.removeTab(contents);
      },
      createWindow: async (details) => {
        host.assert();
        const urls = Array.isArray(details.url)
          ? details.url
          : [details.url ?? "about:blank"];
        if (urls.length !== 1)
          throw new Error("Only one initial window tab is supported");
        const url = host.url(urls[0]!);
        const window = new BrowserWindow({
          show: false,
          width: Math.max(320, Math.min(1600, details.width ?? 900)),
          height: Math.max(240, Math.min(1200, details.height ?? 650)),
          autoHideMenuBar: true,
          webPreferences: {
            session,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
          },
        });
        this.windows.add(window);
        window.once("closed", () => this.windows.delete(window));
        window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
        window.webContents.on("will-navigate", (event, target) => {
          try {
            host.url(target);
          } catch {
            event.preventDefault();
          }
        });
        this.extensions.addTab(window.webContents, window);
        try {
          await window.loadURL(url);
          host.assert();
          if (details.focused === false) window.showInactive();
          else window.show();
          return window;
        } catch (error) {
          window.destroy();
          throw error;
        }
      },
      removeWindow: (window) => {
        if (window.isDestroyed()) return;
        // Extensions may close their own windows, never the application shell.
        const owned = [...this.windows].find((entry) => entry === window);
        if (!owned) throw new Error("Window is not extension-owned");
        owned.close();
      },
      // Optional permissions require an explicit product approval flow.
      requestPermissions: async () => false,
    });
  }
  closeWindows(): void {
    for (const window of this.windows)
      if (!window.isDestroyed()) window.destroy();
    this.windows.clear();
  }
}
