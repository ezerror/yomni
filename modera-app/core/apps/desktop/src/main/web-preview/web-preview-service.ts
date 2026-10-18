import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import {
  dialog,
  session,
  shell,
  WebContentsView,
  type WebContents,
} from "electron";
import type {
  PluginSurfaceBounds,
  WebPreviewCommand,
  WebPreviewState,
} from "@modera/contracts";
import type {
  Surface,
  SurfaceService,
} from "../plugin-surfaces/surface-service";
import { PageAutomation } from "./page-automation";
import { contained, webUrl } from "./policy";

interface Preview {
  id: string;
  owner: Surface;
  view: WebContentsView;
  rect: PluginSurfaceBounds;
  error: string;
  timer?: ReturnType<typeof setTimeout>;
  notification?: ReturnType<typeof setTimeout>;
  lastCall: number;
  calls: number;
}
/** A generic native capability. No plugin-specific UI, IDs, scripts or page-reading API. */
export class WebPreviewService {
  private automation: PageAutomation;
  private activeTabs = new Map<string, string>();
  private multipleTabs = new Map<string, boolean>();
  private pages(owner: Surface): Preview[] {
    return [...this.entries.values()].filter((page) => page.owner === owner);
  }
  private active(owner: Surface): Preview | undefined {
    return this.entries.get(this.activeTabs.get(owner.id) ?? "");
  }
  private live(page: Preview): boolean {
    return this.entries.get(page.id) === page;
  }
  private select(page: Preview): Preview {
    const previous = this.active(page.owner);
    if (previous && previous !== page) {
      page.rect = previous.rect;
      previous.view.webContents.stopFindInPage("clearSelection");
      previous.view.setVisible(false);
    }
    this.activeTabs.set(page.owner.id, page.id);
    this.layoutEntry(page);
    this.notify(page);
    return page;
  }
  private pageSurface(page: Preview): Surface {
    return { ...page.owner, id: page.id };
  }
  execute(
    owner: string,
    command: import("@modera/contracts").WebPageCommand,
    context: import("@modera/contracts").ToolContext,
  ) {
    return this.automation.execute(owner, command, context);
  }
  private entries = new Map<string, Preview>();
  private protectedSessions = new WeakSet<import("electron").Session>();
  constructor(private surfaces: SurfaceService) {
    this.automation = new PageAutomation(
      surfaces,
      (owner) => {
        const page = this.entries.get(owner.id);
        if (!page) throw new Error("Browser page unavailable");
        this.surfaces.nativeGuest(page.owner.view.webContents, "web-preview");
        return page.view.webContents;
      },
      {
        list: (owners) =>
          owners.flatMap((owner) => {
            this.get(owner.view.webContents);
            return this.pages(owner).map((page) => this.pageSurface(page));
          }),
        active: (page) => {
          const entry = this.entries.get(page.id);
          return (
            !!entry &&
            this.active(entry.owner) === entry &&
            entry.owner.view.getVisible()
          );
        },
        create: (owners, command) => {
          const candidates = owners.filter(
            (entry) =>
              !("kind" in entry.request) && entry.request.id === command.panel,
          );
          const owner =
            candidates.find((entry) => entry.view.getVisible()) ??
            candidates.at(-1);
          // Respect the active container's single-tab mode; do not route into a hidden older container.
          if (!owner || this.multipleTabs.get(owner.id) === false)
            return undefined;
          this.surfaces.nativeGuest(owner.view.webContents, "web-preview");
          const url = command.url ? webUrl(command.url) : "";
          const page = this.select(this.create(owner));
          if (url) {
            void page.view.webContents
              .loadURL(url)
              .catch(() => this.notify(page));
          }
          this.surfaces.pageTab(owner, false);
          return this.pageSurface(page);
        },
        tab: (page, close) => {
          const entry = this.entries.get(page.id);
          if (!entry) throw new Error("Browser page unavailable");
          if (close) {
            this.closePage(entry.id);
            if (!this.pages(entry.owner).length)
              this.surfaces.pageTab(entry.owner, true);
          } else {
            this.select(entry);
            this.surfaces.pageTab(entry.owner, false);
          }
        },
      },
    );
    surfaces.attach({
      layout: (owner) => {
        for (const entry of this.pages(owner)) this.layoutEntry(entry);
      },
      close: (owner) => this.close(owner.id),
    });
  }
  private get(sender: WebContents): Preview {
    const owner = this.surfaces.nativeGuest(sender, "web-preview");
    return this.active(owner) ?? this.select(this.create(owner));
  }
  private create(owner: Surface): Preview {
    if (this.pages(owner).length >= 6)
      throw new Error("Browser page limit reached (6)");
    // Persistent sessions are explicit and owner-scoped; other surfaces remain ephemeral.
    const isolated = session.fromPartition(
      owner.persistentSession
        ? `persist:plugin-web-${owner.owner}`
        : `web-preview-${owner.id}`,
      {
        cache: false,
      },
    );
    if (!this.protectedSessions.has(isolated)) {
      this.protectedSessions.add(isolated);
      isolated.setPermissionRequestHandler((_wc, _permission, callback) =>
        callback(false),
      );
      isolated.setPermissionCheckHandler(() => false);
      isolated.on("will-download", (event) => event.preventDefault());
      isolated.webRequest.onBeforeRequest((details, callback) => {
        const protocol = new URL(details.url).protocol;
        callback({
          cancel: ![
            "http:",
            "https:",
            "ws:",
            "wss:",
            "data:",
            "blob:",
          ].includes(protocol),
        });
      });
    }
    const view = new WebContentsView({
      webPreferences: {
        session: isolated,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        devTools: true,
        disableDialogs: true,
        navigateOnDragDrop: false,
        spellcheck: false,
        // Intentionally NO preload. Remote documents cannot call even the restricted plugin SDK.
      },
    });
    const entry: Preview = {
      id: randomUUID(),
      owner,
      view,
      rect: { x: 0, y: 0, width: 0, height: 0, visible: false },
      error: "",
      lastCall: 0,
      calls: 0,
    };
    this.entries.set(entry.id, entry);
    view.setVisible(false);
    owner.parent.contentView.addChildView(view);
    const current = entry;
    const wc = view.webContents;
    this.automation.observe(wc);
    wc.setWindowOpenHandler((details) => {
      // Keep ordinary target=_blank links inside the managed browser. Never
      // create an unmanaged Electron window or silently convert a POST to GET.
      try {
        const url = webUrl(details.url);
        if (details.postBody) throw new Error("Popup requires POST");
        current.error = "";
        setImmediate(() => {
          if (!this.live(current) || wc.isDestroyed()) return;
          void wc.loadURL(url).catch(() => this.notify(current));
        });
      } catch {
        current.error = "popup-blocked";
        this.notify(current);
      }
      return { action: "deny" };
    });
    const guard = (event: Electron.Event, url: string) => {
      try {
        webUrl(url);
      } catch {
        event.preventDefault();
        current.error = "navigation-blocked";
        this.notify(current);
      }
    };
    wc.on("will-navigate", guard);
    wc.on("will-redirect", guard);
    wc.on("will-attach-webview", (event) => event.preventDefault());
    wc.on("did-start-loading", () => {
      clearTimeout(current.timer);
      current.timer = setTimeout(() => {
        wc.stop();
        current.error = "timeout";
        this.notify(current);
      }, 30000);
      this.notify(current);
    });
    wc.on("did-stop-loading", () => {
      clearTimeout(current.timer);
      this.notify(current);
    });
    wc.on("did-navigate", () => this.notify(current));
    wc.on("did-navigate-in-page", () => this.notify(current));
    wc.on("page-title-updated", () => this.notify(current));
    wc.on("did-fail-load", (_event, code, _description, _url, mainFrame) => {
      if (mainFrame && code !== -3) {
        current.error = "load-failed";
        this.notify(current);
      }
    });
    wc.on("render-process-gone", () => {
      current.error = "page-crashed";
      view.setVisible(false);
      this.notify(current);
    });
    return entry;
  }
  private state(entry: Preview): WebPreviewState {
    const wc = entry.view.webContents;
    return {
      activeTab: entry.id,
      multipleTabs: this.multipleTabs.get(entry.owner.id) !== false,
      tabs: this.pages(entry.owner).map((page) => ({
        id: page.id,
        url: page.view.webContents.getURL(),
        title: page.view.webContents.getTitle().slice(0, 300),
        loading: page.view.webContents.isLoading(),
      })),
      url: wc.getURL(),
      title: wc.getTitle().slice(0, 300),
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      error: entry.error,
      zoomFactor: wc.getZoomFactor(),
    };
  }
  private notify(entry: Preview): void {
    if (entry.notification) return;
    entry.notification = setTimeout(() => {
      delete entry.notification;
      if (this.live(entry) && !entry.owner.view.webContents.isDestroyed())
        entry.owner.view.webContents.send(
          "frontend:web-changed",
          this.state(this.active(entry.owner) ?? entry),
        );
    }, 50);
  }
  async capture(sender: WebContents): Promise<string> {
    const entry = this.get(sender);
    const image = await entry.view.webContents.capturePage();
    return (
      "data:image/jpeg;base64," +
      image
        .resize({ width: Math.min(image.getSize().width, 1920) })
        .toJPEG(80)
        .toString("base64")
    );
  }
  async command(
    sender: WebContents,
    command: WebPreviewCommand,
  ): Promise<WebPreviewState> {
    let entry = this.get(sender);
    if (command.type === "tab-create")
      return this.state(this.select(this.create(entry.owner)));
    if (command.type === "tabs-mode") {
      if (!command.multiple)
        for (const page of this.pages(entry.owner))
          if (page !== entry) this.closePage(page.id);
      this.multipleTabs.set(entry.owner.id, command.multiple);
      return this.state(entry);
    }
    if (command.type === "tab-select" || command.type === "tab-close") {
      const target = this.entries.get(command.id);
      if (!target || target.owner !== entry.owner)
        throw new Error("Browser tab unavailable");
      if (command.type === "tab-select") entry = this.select(target);
      else {
        this.closePage(target.id);
        entry =
          this.active(entry.owner) ?? this.select(this.create(entry.owner));
      }
      return this.state(entry);
    }
    if (Date.now() - entry.lastCall > 1000) {
      entry.lastCall = Date.now();
      entry.calls = 0;
    }
    if (++entry.calls > 20)
      throw new Error("Web preview request rate exceeded");
    const wc = entry.view.webContents;
    if (command.type !== "state") entry.error = "";
    switch (command.type) {
      case "zoom":
        wc.setZoomFactor(command.factor);
        break;
      case "find":
        if (command.text) wc.findInPage(command.text);
        else wc.stopFindInPage("clearSelection");
        break;
      case "clear-cache":
        await wc.session.clearCache();
        break;
      case "clear-cookies":
        await wc.session.clearStorageData({ storages: ["cookies"] });
        break;
      case "hard-reload":
        wc.reloadIgnoringCache();
        break;
      case "devtools":
        wc.openDevTools({ mode: "detach" });
        break;
      case "screenshot": {
        const result = await dialog.showSaveDialog(entry.owner.parent, {
          defaultPath: "browser-screenshot.png",
          filters: [{ name: "PNG", extensions: ["png"] }],
        });
        if (!result.canceled && result.filePath)
          await writeFile(result.filePath, (await wc.capturePage()).toPNG());
        break;
      }

      case "navigate": {
        const url = webUrl(command.url);
        // Do not keep IPC pending for the network load; state is delivered as bounded events.
        void wc.loadURL(url).catch(() => {
          if (this.live(entry)) this.notify(entry);
        });
        break;
      }
      case "back":
        if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
        break;
      case "forward":
        if (wc.navigationHistory.canGoForward())
          wc.navigationHistory.goForward();
        break;
      case "reload":
        if (wc.getURL()) wc.reload();
        break;
      case "stop":
        wc.stop();
        break;
      case "external":
        await shell.openExternal(webUrl(wc.getURL()));
        break;
    }
    if (!this.live(entry)) throw new Error("Preview closed");
    return this.state(entry);
  }
  layout(sender: WebContents, rect: PluginSurfaceBounds): void {
    const entry = this.get(sender);
    entry.rect = rect;
    this.layoutEntry(entry);
  }
  private layoutEntry(entry: Preview): void {
    const parent = entry.owner.view;
    const bounds = parent.getBounds();
    // The host owns the outer rectangle. Guests can only reserve space INSIDE their surface.
    const visible =
      this.active(entry.owner) === entry &&
      parent.getVisible() &&
      entry.rect.visible &&
      contained(entry.rect, bounds);
    if (visible)
      entry.view.setBounds({
        x: bounds.x + entry.rect.x,
        y: bounds.y + entry.rect.y,
        width: entry.rect.width,
        height: entry.rect.height,
      });
    entry.view.setVisible(visible);
  }
  private close(id: string): void {
    this.activeTabs.delete(id);
    for (const entry of [...this.entries.values()])
      if (entry.owner.id === id) this.closePage(entry.id);
    this.multipleTabs.delete(id);
  }
  private closePage(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id);
    if (
      this.active(entry.owner) === undefined &&
      this.activeTabs.get(entry.owner.id) === id
    ) {
      this.activeTabs.delete(entry.owner.id);
      const next = this.pages(entry.owner).at(-1);
      if (next) {
        next.rect = entry.rect;
        this.select(next);
      }
    }
    const next = this.active(entry.owner);
    if (next) this.notify(next);
    clearTimeout(entry.timer);
    clearTimeout(entry.notification);
    if (!entry.owner.parent.isDestroyed())
      entry.owner.parent.contentView.removeChildView(entry.view);
    const wc = entry.view.webContents;
    if (!wc.isDestroyed()) {
      if (!entry.owner.persistentSession && !this.pages(entry.owner).length)
        wc.session.webRequest.onBeforeRequest(null);
      const isolated = wc.session;
      wc.close({ waitForBeforeUnload: false });
      if (!entry.owner.persistentSession && !this.pages(entry.owner).length)
        void isolated.clearStorageData().catch(() => {});
    }
  }
}
