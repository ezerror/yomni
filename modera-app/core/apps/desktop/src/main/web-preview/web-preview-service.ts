import { randomUUID } from "node:crypto";
import {
  clipboard,
  session,
  shell,
  WebContentsView,
  type WebContents,
} from "electron";
import type {
  PluginSurfaceBounds,
  WebPreviewCommand,
  WebPreviewState,
  WebPreviewOpenRequest,
} from "@modera/contracts";
import type { SurfaceService } from "../plugin-surfaces/surface-service";
import { PageContextMenus } from "./page-context-menu";
import { PageAutomation } from "./page-automation";
import { PageFullscreen } from "./page-fullscreen";
import { PageFind } from "./page-find";
import { PageDevice } from "./page-device";
import {
  PageContainers,
  type PageContainer,
  type HostPageBinding,
} from "./page-containers";
import { contained, webUrl } from "./policy";

interface Preview {
  id: string;
  owner: PageContainer;
  view: WebContentsView;
  rect: PluginSurfaceBounds;
  error: string;
  favicon?: string;
  findDark?: boolean | undefined;
  device?: PageDevice;
  timer?: ReturnType<typeof setTimeout>;
  notification?: ReturnType<typeof setTimeout>;
  lastCall: number;
  calls: number;
}
/** A generic native capability. No plugin-specific UI, IDs, scripts or page-reading API. */
export class WebPreviewService {
  private readonly find = new PageFind();
  private automation: PageAutomation<PageContainer>;
  readonly containers: PageContainers;
  private readonly contextMenus = new PageContextMenus();
  private readonly presentedMenus = new Set<string>();
  private readonly changingTabs = new Set<string>();
  private readonly fullscreen = new PageFullscreen((view) => {
    const page = [...this.entries.values()].find(
      (entry) => entry.view === view,
    );
    if (page) this.layoutEntry(page);
  });
  private canFullscreen(contents: WebContents | null): boolean {
    const page = [...this.entries.values()].find(
      (entry) => entry.view.webContents === contents,
    );
    if (
      !page ||
      this.active(page.owner) !== page ||
      !page.view.getVisible() ||
      !page.owner.view.getVisible()
    )
      return false;
    try {
      page.owner.assert();
      webUrl(page.view.webContents.getURL());
      return true;
    } catch {
      return false;
    }
  }
  private menuLayer(entry: Preview, open: boolean): void {
    const owner = entry.owner.legacy;
    if (!owner) return;
    if (open) {
      this.presentedMenus.add(owner.id);
      owner.view.setBackgroundColor("#00000000");
      owner.parent.contentView.addChildView(owner.view);
      owner.view.webContents.focus();
    } else if (
      this.presentedMenus.delete(owner.id) &&
      !owner.parent.isDestroyed()
    ) {
      const active = this.active(entry.owner);
      if (active) owner.parent.contentView.addChildView(active.view);
    }
  }
  private readonly pendingOpens = new Map<
    string,
    { source: Preview; request: WebPreviewOpenRequest }[]
  >();
  private openFromPage(
    source: Preview,
    url: string,
    background: boolean,
  ): void {
    if (!this.live(source)) throw new Error("Browser page unavailable");
    source.owner.assert();
    if (this.changingTabs.has(source.owner.id))
      throw new Error("Browser tabs are changing");
    url = webUrl(url);
    if (this.multipleTabs.get(source.owner.id) === false) {
      const queue = this.pendingOpens.get(source.owner.id) ?? [];
      if (queue.length >= 16)
        throw new Error("Browser open request limit reached");
      queue.push({ source, request: { id: randomUUID(), url, background } });
      this.pendingOpens.set(source.owner.id, queue);
      this.notify(source);
      return;
    }
    const page = this.create(source.owner);
    page.rect = source.rect;
    if (!background) this.select(page);
    void page.view.webContents.loadURL(url).catch(() => {
      if (this.live(page)) this.notify(page);
    });
    if (!background && source.owner.view.getVisible() && page.rect.visible)
      page.view.webContents.focus();
    this.notify(source);
  }
  private activeTabs = new Map<string, string>();
  private multipleTabs = new Map<string, boolean>();
  private pages(owner: PageContainer): Preview[] {
    return [...this.entries.values()].filter((page) => page.owner === owner);
  }
  private active(owner: PageContainer): Preview | undefined {
    return this.entries.get(this.activeTabs.get(owner.id) ?? "");
  }
  private live(page: Preview): boolean {
    return this.entries.get(page.id) === page;
  }
  private select(page: Preview): Preview {
    const previous = this.active(page.owner);
    if (previous && previous !== page) {
      this.fullscreen.leave(previous.view);
      this.find.close(previous.view);
      this.menuLayer(previous, false);
      this.contextMenus.invalidate(previous.id);
      page.rect = previous.rect;
      previous.view.webContents.stopFindInPage("clearSelection");
      previous.view.setVisible(false);
    }
    this.activeTabs.set(page.owner.id, page.id);
    this.layoutEntry(page);
    this.notify(page);
    return page;
  }
  private pageSurface(page: Preview): PageContainer {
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
    this.containers = new PageContainers(surfaces);
    this.automation = new PageAutomation(
      {
        currentPageContext: (context) => surfaces.currentPageContext(context),
        openPluginPanel: (...args) => surfaces.openPluginPanel(...args),
        openPage: (...args) => surfaces.openPage(...args),
        pageScope: (owner, context) => this.containers.scope(owner, context),
        pageTab: (page, close) => page.tab(close),
      },
      (owner) => {
        const page = this.entries.get(owner.id);
        if (!page) throw new Error("Browser page unavailable");
        page.owner.assert();
        return page.view.webContents;
      },
      {
        list: (owners) =>
          owners.flatMap((owner) => {
            this.active(owner) ?? this.select(this.create(owner));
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
              !("kind" in entry.request) &&
              entry.request.id === command.panel &&
              this.multipleTabs.get(entry.id) !== false,
          );
          const owner =
            candidates.find((entry) => entry.view.getVisible()) ??
            candidates.at(-1);
          // Owners are already restricted to the actual conversation. A single-tab
          // container must not mask a reusable multi-tab container in that scope.
          if (!owner) return undefined;
          if (this.changingTabs.has(owner.id))
            throw new Error("Browser tabs are changing");
          owner.assert();
          const url = command.url ? webUrl(command.url) : "";
          const page = this.select(this.create(owner));
          if (url) {
            void page.view.webContents
              .loadURL(url)
              .catch(() => this.notify(page));
          }
          owner.tab(false);
          return this.pageSurface(page);
        },
        tab: (page, close) => {
          const entry = this.entries.get(page.id);
          if (!entry) throw new Error("Browser page unavailable");
          if (this.changingTabs.has(entry.owner.id))
            throw new Error("Browser tabs are changing");
          if (close) {
            this.closePage(entry.id);
            if (!this.pages(entry.owner).length) entry.owner.tab(true);
          } else {
            this.select(entry);
            entry.owner.tab(false);
          }
        },
      },
    );
    this.containers.onLayout = (owner) => {
      for (const entry of this.pages(owner)) {
        if (!owner.view.getVisible()) {
          this.menuLayer(entry, false);
          const hadMenu = !!this.contextMenus.view(entry.id);
          this.contextMenus.invalidate(entry.id);
          this.pendingOpens.delete(owner.id);
          if (hadMenu) this.notify(entry);
        }
        this.layoutEntry(entry);
      }
    };
    this.containers.onClose = (owner) => this.close(owner.id);
  }
  private get(sender: WebContents): Preview {
    const owner = this.containers.fromLegacy(sender);
    return this.active(owner) ?? this.select(this.create(owner));
  }
  private create(owner: PageContainer): Preview {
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
      isolated.setPermissionRequestHandler((wc, permission, callback) =>
        callback(permission === "fullscreen" && this.canFullscreen(wc)),
      );
      isolated.setPermissionCheckHandler(
        (wc, permission) =>
          permission === "fullscreen" && this.canFullscreen(wc),
      );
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
        // Fullscreen belongs to the native page adapter, not Electron's default window resizing.
        disableHtmlFullscreenWindowResize: true,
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
    current.device = new PageDevice(view, () => {
      if (!this.live(current) || this.active(current.owner) !== current)
        throw new Error("Page unavailable");
      current.owner.assert();
    });
    wc.on("dom-ready", () => {
      try {
        current.device?.documentReady();
      } catch (error) {
        console.warn("Page device initialization declined", error);
      }
    });
    wc.on("enter-html-full-screen", () => {
      this.find.close(view);
      if (this.canFullscreen(wc))
        this.fullscreen.enter(view, current.owner.parent);
      else
        void wc
          .executeJavaScript(
            "if (document.fullscreenElement) document.exitFullscreen()",
          )
          .catch(() => {});
    });
    wc.on("leave-html-full-screen", () => this.fullscreen.leave(view, false));
    this.automation.observe(wc);
    wc.on("before-input-event", (event, input) => {
      if (
        input.type !== "keyDown" ||
        !(input.control || input.meta) ||
        input.key.toLowerCase() !== "f"
      )
        return;
      if (
        !this.live(current) ||
        this.active(current.owner) !== current ||
        !view.getVisible()
      )
        return;
      event.preventDefault();
      try {
        this.openFind(current);
      } catch {
        /* Revoked/hidden pages cannot open chrome. */
      }
    });
    wc.on("context-menu", (event, params) => {
      event.preventDefault();
      if (
        !this.live(current) ||
        this.active(current.owner) !== current ||
        !view.getVisible()
      )
        return;
      try {
        current.owner.assert();
        this.contextMenus.capture(
          current.id,
          wc,
          params,
          current.rect,
          this.multipleTabs.get(current.owner.id) !== false,
          current.owner.scale(),
        );
        this.notify(current, true);
      } catch {
        this.contextMenus.invalidate(current.id);
      }
    });
    wc.on(
      "did-start-navigation",
      (_event, _url, _inPlace, mainFrame, processId, routingId) => {
        if (mainFrame && !_inPlace) {
          current.device?.navigating();
          this.fullscreen.leave(view);
          this.find.close(view);
        }
        if (mainFrame && !_inPlace) delete current.favicon;
        this.menuLayer(current, false);
        this.contextMenus.navigating(
          current.id,
          mainFrame,
          processId,
          routingId,
        );
        this.notify(current);
      },
    );
    wc.setWindowOpenHandler((details) => {
      try {
        const url = webUrl(details.url);
        // Do not turn a POST or unsupported popup into a different GET request.
        if (details.postBody || details.disposition === "other")
          throw new Error("Unsupported popup");
        this.openFromPage(
          current,
          url,
          details.disposition === "background-tab",
        );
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
    wc.on("page-favicon-updated", (_event, urls) => {
      if (!this.live(current)) return;
      const favicon = urls.find((value) => {
        if (value.length > 32768) return false;
        if (
          /^data:image\/(?:png|gif|jpeg|webp|avif|x-icon|vnd.microsoft.icon|svg\+xml)[;,]/i.test(
            value,
          )
        )
          return true;
        try {
          webUrl(value);
          return true;
        } catch {
          return false;
        }
      });
      if (favicon) current.favicon = favicon;
      else delete current.favicon;
      this.notify(current);
    });
    wc.on("did-fail-load", (_event, code, _description, _url, mainFrame) => {
      if (mainFrame && code !== -3) {
        current.error = "load-failed";
        this.notify(current);
      }
    });
    wc.on("render-process-gone", () => {
      current.device?.crashed();
      this.fullscreen.leave(view);
      this.find.close(view);
      this.contextMenus.invalidate(current.id);
      this.pendingOpens.set(
        current.owner.id,
        (this.pendingOpens.get(current.owner.id) ?? []).filter(
          (item) => item.source !== current,
        ),
      );
      current.error = "page-crashed";
      view.setVisible(false);
      this.notify(current);
    });
    return entry;
  }
  private openFind(entry: Preview) {
    this.find.open(
      entry.view,
      entry.owner,
      () => {
        if (
          !this.live(entry) ||
          this.active(entry.owner) !== entry ||
          !entry.view.getVisible()
        )
          throw new Error("Page unavailable");
        entry.owner.assert();
      },
      entry.findDark,
    );
  }
  private state(entry: Preview): WebPreviewState {
    const wc = entry.view.webContents;
    const contextMenu = this.contextMenus.view(entry.id);
    return {
      ...(contextMenu ? { contextMenu } : {}),
      openRequests: (this.pendingOpens.get(entry.owner.id) ?? []).map(
        (item) => item.request,
      ),
      activeTab: entry.id,
      multipleTabs: this.multipleTabs.get(entry.owner.id) !== false,
      tabs: this.pages(entry.owner).map((page) => ({
        id: page.id,
        url: page.view.webContents.getURL(),
        title: page.view.webContents.getTitle().slice(0, 300),
        loading: page.view.webContents.isLoading(),
        ...(page.favicon ? { favicon: page.favicon } : {}),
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
  private notify(entry: Preview, immediate = false): void {
    if (immediate) {
      clearTimeout(entry.notification);
      delete entry.notification;
      if (this.live(entry))
        entry.owner.send(this.state(this.active(entry.owner) ?? entry));
      return;
    }
    if (entry.notification) return;
    entry.notification = setTimeout(() => {
      delete entry.notification;
      if (this.live(entry))
        entry.owner.send(this.state(this.active(entry.owner) ?? entry));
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
    return this.dispatch(this.get(sender), command);
  }
  async hostCommand(
    token: string,
    command: WebPreviewCommand,
  ): Promise<WebPreviewState> {
    const owner = this.containers.get(token);
    return this.dispatch(
      this.active(owner) ?? this.select(this.create(owner)),
      command,
    );
  }
  bindHost(token: string, binding: HostPageBinding): void {
    this.containers.bind(token, binding);
  }
  hostLayout(
    token: string,
    rect: PluginSurfaceBounds,
    frame: PluginSurfaceBounds,
  ): void {
    const owner = this.containers.get(token);
    if (
      rect.visible &&
      (!contained(frame, owner.bounds()) ||
        rect.x < frame.x ||
        rect.y < frame.y ||
        rect.x + rect.width > frame.x + frame.width ||
        rect.y + rect.height > frame.y + frame.height)
    ) {
      this.containers.hide(token);
      throw new Error("Page viewport exceeds its host panel");
    }
    const entry = this.active(owner) ?? this.select(this.create(owner));
    this.containers.layout(token, rect);
    entry.rect = rect;
    this.containers.onLayout(owner);
  }
  async hostCapture(token: string): Promise<string> {
    const owner = this.containers.get(token);
    const page = this.active(owner) ?? this.select(this.create(owner));
    const image = await page.view.webContents.capturePage();
    this.containers.get(token);
    if (!this.live(page)) throw new Error("Browser page unavailable");
    return "data:image/png;base64," + image.toPNG().toString("base64");
  }
  private async dispatch(
    entry: Preview,
    command: WebPreviewCommand,
  ): Promise<WebPreviewState> {
    entry.owner.assert();
    if (command.type === "context-present") {
      if (this.contextMenus.view(entry.id)?.token !== command.token)
        throw new Error("Page menu expired");
      this.menuLayer(entry, true);
      return this.state(entry);
    }
    if (command.type === "context-dismiss") {
      this.contextMenus.dismiss(entry.id, command.token);
      if (!this.contextMenus.view(entry.id)) this.menuLayer(entry, false);
      return this.state(entry);
    }
    if (command.type === "context-action") {
      this.menuLayer(entry, false);
      await this.contextMenus.execute(
        entry.id,
        entry.view.webContents,
        command.token,
        command.action,
        (url, background) => this.openFromPage(entry, url, background),
      );
      // A context action may select a newly created page.
      entry.owner.assert();
      if (!this.live(entry)) throw new Error("Browser page unavailable");
      return this.state(this.active(entry.owner) ?? entry);
    }
    if (command.type === "open-request") {
      const queue = this.pendingOpens.get(entry.owner.id) ?? [];
      const pending = queue.find((item) => item.request.id === command.id);
      if (!pending || !this.live(pending.source))
        throw new Error("Browser open request expired");
      this.pendingOpens.set(
        entry.owner.id,
        queue.filter((item) => item !== pending),
      );
      return { ...this.state(entry), openRequest: pending.request };
    }
    if (this.changingTabs.has(entry.owner.id))
      throw new Error("Browser tabs are changing");
    if (command.type === "tab-create")
      return this.state(this.select(this.create(entry.owner)));
    if (command.type === "tabs-mode") {
      if (!command.multiple) {
        const pages = this.pages(entry.owner).filter((page) => page !== entry);
        if (pages.length) {
          if (command.resources?.length !== pages.length)
            throw new Error("Page transfer resources required");
          this.changingTabs.add(entry.owner.id);
          try {
            const targets = await entry.owner.prepare(command.resources);
            // Preparation is all-or-nothing. No URL reload or page destruction during handover.
            pages.forEach((page, index) => {
              this.find.close(page.view);
              this.contextMenus.invalidate(page.id);
              clearTimeout(page.notification);
              delete page.notification;
              page.owner = targets[index]!;
              this.multipleTabs.set(page.owner.id, false);
              this.activeTabs.set(page.owner.id, page.id);
              page.view.setVisible(false);
              this.notify(page, true);
              page.owner.tab(false, page.view.webContents.getTitle());
            });
            entry.owner.tab(false);
          } finally {
            this.changingTabs.delete(entry.owner.id);
          }
        }
      }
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
        if (command.text)
          wc.findInPage(command.text, {
            forward: command.forward ?? true,
            findNext: command.next ?? false,
          });
        else wc.stopFindInPage("clearSelection");
        break;
      case "find-toolbar":
        entry.findDark = command.dark;
        if (command.open) this.openFind(entry);
        else this.find.close(entry.view);
        break;
      case "device":
        entry.device?.configure(command);
        break;
      case "clear-data": {
        const dataTypes: NonNullable<Electron.ClearDataOptions["dataTypes"]> =
          [];
        if (command.cookies)
          dataTypes.push(
            "cookies",
            "fileSystems",
            "indexedDB",
            "localStorage",
            "serviceWorkers",
            "webSQL",
            "backgroundFetch",
          );
        if (command.cache) dataTypes.push("cache");
        if (command.downloads) dataTypes.push("downloads");
        if (dataTypes.length) await wc.session.clearData({ dataTypes });
        entry.owner.assert();
        break;
      }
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
        const image = await wc.capturePage();
        if (!this.live(entry)) throw new Error("Preview closed");
        entry.owner.assert();
        clipboard.writeImage(image);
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
    // A native-page context click starts in another WebContents. Move keyboard
    // focus to the trusted menu presenter only while that menu is displayed.
    if (
      !rect.visible &&
      this.contextMenus.view(entry.id) &&
      entry.owner.view.getVisible() &&
      entry.owner.parent.isFocused()
    )
      entry.owner.legacy?.view.webContents.focus();
  }
  private layoutEntry(entry: Preview): void {
    const parent = entry.owner.view;
    const bounds = entry.owner.bounds();
    // The host owns the outer rectangle. Guests can only reserve space INSIDE their surface.
    const visible =
      this.active(entry.owner) === entry &&
      parent.getVisible() &&
      entry.rect.visible &&
      contained(entry.rect, bounds);
    const scale = entry.owner.scale();
    if (!visible) {
      this.fullscreen.leave(entry.view);
      this.find.close(entry.view);
    }
    if (visible && !this.fullscreen.layout(entry.view))
      entry.view.setBounds({
        x: Math.round((bounds.x + entry.rect.x) * scale),
        y: Math.round((bounds.y + entry.rect.y) * scale),
        width: Math.round(entry.rect.width * scale),
        height: Math.round(entry.rect.height * scale),
      });
    entry.view.setVisible(visible);
    if (visible) {
      this.find.layout(entry.view);
      try {
        entry.device?.flush();
      } catch (error) {
        console.warn("Page device layout declined", error);
      }
    }
    if (this.presentedMenus.has(entry.owner.id)) {
      if (!this.contextMenus.view(entry.id)) this.menuLayer(entry, false);
      else entry.owner.legacy?.view.setBackgroundColor("#00000000");
    }
  }
  private close(id: string): void {
    this.activeTabs.delete(id);
    for (const entry of [...this.entries.values()])
      if (entry.owner.id === id) this.closePage(entry.id);
    this.multipleTabs.delete(id);
    this.pendingOpens.delete(id);
  }
  private closePage(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.fullscreen.leave(entry.view);
    this.find.close(entry.view);
    this.menuLayer(entry, false);
    this.contextMenus.invalidate(id);
    this.pendingOpens.set(
      entry.owner.id,
      (this.pendingOpens.get(entry.owner.id) ?? []).filter(
        (item) => item.source !== entry,
      ),
    );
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
      const lastInPartition = ![...this.entries.values()].some(
        (page) => page.view.webContents.session === wc.session,
      );
      if (!entry.owner.persistentSession && lastInPartition)
        wc.session.webRequest.onBeforeRequest(null);
      const isolated = wc.session;
      wc.close({ waitForBeforeUnload: false });
      if (!entry.owner.persistentSession && lastInPartition)
        void isolated.clearStorageData().catch(() => {});
    }
  }
}
