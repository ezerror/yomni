import { profilePathsFromElectron } from "../infrastructure/profile-paths";
import { randomUUID, createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import {
  clipboard,
  app,
  BrowserWindow,
  dialog,
  ipcMain,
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
} from "@anypal/contracts";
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
import { guestPageHost } from "./guest-page-host";
import { GuestPageView, type PageView } from "./guest-page-view";
import { PageAnnotations } from "./page-annotations";
import { AnnotationDrafts } from "./annotation-drafts";
import { BrowserExtensions } from "./browser-extensions";
import { BrowserExtensionRuntime } from "./browser-extension-runtime";
import { PageChromeStore } from "./page-chrome-store";

interface Preview {
  id: string;
  owner: PageContainer;
  view: PageView;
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
  private readonly annotations = new PageAnnotations();
  private readonly annotationDrafts = new AnnotationDrafts();
  private readonly annotationSubmissions = new Set<string>();
  private readonly extensionManagers = new Map<string, BrowserExtensions>();
  private readonly chromeStores = new WeakMap<WebContents, PageChromeStore>();
  private readonly extensionStates = new WeakMap<
    Electron.Session,
    import("@anypal/contracts").WebPreviewExtension[]
  >();
  private readonly extensionReady = new WeakMap<
    Electron.Session,
    Promise<void>
  >();
  private readonly extensionWindows = new Map<
    Electron.Session,
    Set<BrowserWindow>
  >();
  private updateExtensionState(
    isolated: Electron.Session,
    items: import("@anypal/contracts").WebPreviewExtension[],
    source?: WebContents,
  ): void {
    const before = this.extensionStates.get(isolated) ?? [];
    this.extensionStates.set(isolated, items);
    for (const page of this.entries.values()) {
      const wc =
        page.view instanceof GuestPageView
          ? page.view.contents
          : page.view.webContents;
      if (wc?.session !== isolated) continue;
      const store = wc === source ? undefined : this.chromeStores.get(wc);
      for (const item of before) {
        if (!items.some((next) => next.id === item.id))
          store?.emit("uninstalled", item.id);
      }
      for (const item of items) {
        const previous = before.find((entry) => entry.id === item.id);
        const info = {
          id: item.id,
          name: item.name,
          version: item.version,
          enabled: item.enabled,
          installType: "normal",
          type: "extension",
        };
        if (!previous) store?.emit("installed", info);
        else if (previous.enabled !== item.enabled)
          store?.emit(item.enabled ? "enabled" : "disabled", info);
      }
      this.notify(page);
    }
  }
  private extensions(owner: PageContainer): BrowserExtensions {
    let manager = this.extensionManagers.get(owner.owner);
    if (!manager) {
      manager = new BrowserExtensions(
        join(
          profilePathsFromElectron(app.getPath("userData")).browserExtensions,
          createHash("sha256").update(owner.owner).digest("hex"),
        ),
      );
      this.extensionManagers.set(owner.owner, manager);
    }
    return manager;
  }
  private readonly extensionRuntimes = new WeakMap<
    Electron.Session,
    BrowserExtensionRuntime
  >();
  private extensionPage(contents: WebContents): Preview | undefined {
    return [...this.entries.values()].find(
      (page) =>
        (page.view instanceof GuestPageView
          ? page.view.contents
          : page.view.webContents) === contents,
    );
  }
  private ensureExtensionRuntime(
    isolated: Electron.Session,
    initialOwner: PageContainer,
  ): void {
    if (this.extensionRuntimes.has(isolated)) return;
    const owner = () => {
      const page = [...this.entries.values()].find(
        (page) =>
          page.owner.owner === initialOwner.owner &&
          page.owner.view.getVisible(),
      );
      const current = page?.owner ?? initialOwner;
      current.assert();
      return current;
    };
    const allowed = (value: string) => {
      if (
        value === "about:blank" ||
        this.extensions(initialOwner).isLoadedUrl(isolated, value)
      )
        return value;
      return webUrl(value);
    };
    const runtime = new BrowserExtensionRuntime(isolated, {
      assert: () => {
        owner();
      },
      url: allowed,
      createTab: async (details) => {
        const current = owner();
        if (details.windowId != null && details.windowId !== current.parent.id)
          throw new Error("Window is outside this browser owner");
        const url = allowed(details.url ?? "about:blank");
        const page = this.create(current);
        try {
          if (details.active !== false || !this.active(current))
            this.select(page);
          else {
            page.rect = this.active(current)!.rect;
            this.notify(page);
          }
          const wc = await this.contents(page);
          await wc.loadURL(url);
          this.notify(page);
          return [wc, current.parent];
        } catch (error) {
          this.closePage(page.id);
          throw error;
        }
      },
      selectTab: (contents) => {
        const page = this.extensionPage(contents);
        if (page && this.active(page.owner) !== page) {
          page.owner.assert();
          this.select(page);
        }
      },
      removeTab: (contents) => {
        const page = this.extensionPage(contents);
        if (page) {
          page.owner.assert();
          this.closePage(page.id);
        }
      },
    });
    this.extensionRuntimes.set(isolated, runtime);
  }
  private assertActive(entry: Preview): void {
    entry.owner.assert();
    if (
      !this.live(entry) ||
      this.active(entry.owner) !== entry ||
      !entry.view.getVisible() ||
      !entry.owner.view.getVisible()
    )
      throw new Error("Active browser page required");
  }
  private readonly guests = guestPageHost();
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
      (entry) =>
        (entry.view instanceof GuestPageView
          ? entry.view.contents
          : entry.view.webContents) === contents,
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
      if (owner.view instanceof WebContentsView)
        owner.parent.contentView.addChildView(owner.view);
      owner.view.webContents.focus();
    } else if (
      this.presentedMenus.delete(owner.id) &&
      !owner.parent.isDestroyed()
    ) {
      const active = this.active(entry.owner);
      if (active && active.view instanceof WebContentsView)
        owner.parent.contentView.addChildView(active.view);
    }
  }
  private readonly pendingOpens = new Map<
    string,
    { source: Preview; request: WebPreviewOpenRequest }[]
  >();
  private readonly recentOpen = new WeakMap<
    WebContents,
    { url: string; at: number; path: string }
  >();
  private openRelayed(
    page: Preview,
    url: string,
    background: boolean,
    path: string,
  ) {
    const wc = page.view.webContents;
    const last = this.recentOpen.get(wc);
    if (last?.url === url && last.path !== path && Date.now() - last.at < 300)
      return;
    this.recentOpen.set(wc, { url, at: Date.now(), path });
    this.openFromPage(page, url, background);
  }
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
    this.navigate(page, url);
    if (!background && source.owner.view.getVisible() && page.rect.visible)
      if (!(page.view instanceof GuestPageView) || page.view.contents)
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
      const contents =
        previous.view instanceof GuestPageView
          ? previous.view.contents
          : previous.view.webContents;
      if (contents) this.annotations.cancel(contents);
      this.fullscreen.leave(previous.view);
      this.find.close(previous.view);
      this.menuLayer(previous, false);
      this.contextMenus.invalidate(previous.id);
      page.rect = previous.rect;
      if (!(previous.view instanceof GuestPageView) || previous.view.contents)
        previous.view.webContents.stopFindInPage("clearSelection");
      previous.view.setVisible(false);
    }
    this.activeTabs.set(page.owner.id, page.id);
    const contents =
      page.view instanceof GuestPageView
        ? page.view.contents
        : page.view.webContents;
    if (contents)
      this.extensionRuntimes
        .get(contents.session)
        ?.extensions.selectTab(contents);
    this.layoutEntry(page);
    this.notify(page);
    return page;
  }
  private pageSurface(page: Preview): PageContainer {
    return { ...page.owner, id: page.id };
  }
  async execute(
    owner: string,
    command: import("@anypal/contracts").WebPageCommand,
    context: import("@anypal/contracts").ToolContext,
  ) {
    return this.automation.execute(
      owner,
      command,
      await this.surfaces.pageContext(context),
    );
  }
  private entries = new Map<string, Preview>();
  private protectedSessions = new WeakSet<import("electron").Session>();
  constructor(
    private surfaces: SurfaceService,
    private attachments?: import("../extensions/attachment-service").AttachmentService,
  ) {
    ipcMain.handle(
      "composer:browser-annotation-action",
      async (event, input: unknown) => {
        if (event.senderFrame !== event.sender.mainFrame)
          throw new Error("Host document required");
        const value = z
          .object({
            projectId: z.string().min(1).max(200),
            sessionId: z.string().max(200).optional(),
            pageId: z.string().uuid(),
            commentId: z.string().uuid(),
            action: z.enum(["edit", "remove"]),
          })
          .strict()
          .parse(input);
        const entry = this.entries.get(value.pageId);
        if (!entry) {
          if (
            value.action !== "remove" ||
            !BrowserWindow.fromWebContents(event.sender)
          )
            return false;
          await this.annotationDrafts.stage(event.sender, {
            projectId: value.projectId,
            ...(value.sessionId ? { sessionId: value.sessionId } : {}),
            removeId: value.commentId,
          });
          return true;
        }
        if (
          entry.owner.parent.webContents !== event.sender ||
          entry.owner.projectId !== value.projectId ||
          (entry.owner.request.sessionId || "") !== (value.sessionId || "")
        )
          throw new Error("Annotation outside source conversation");
        entry.owner.assert();
        const contents = await this.contents(entry);
        entry.owner.send({
          ...this.state(entry),
          annotations: { ...this.annotations.state(contents), focus: true },
        });
        if (value.action === "remove") {
          await this.annotationDrafts.stage(event.sender, {
            projectId: entry.owner.projectId,
            ...(value.sessionId ? { sessionId: value.sessionId } : {}),
            removeId: value.commentId,
          });
          if (entry.view.getVisible())
            this.annotations.remove(contents, value.commentId);
          else {
            entry.owner.tab(false, this.title(entry));
            this.select(entry);
            for (let count = 0; count < 40 && !entry.view.getVisible(); count++)
              await new Promise((resolve) => setTimeout(resolve, 25));
            this.annotations.remove(contents, value.commentId);
          }
          return true;
        }
        entry.owner.tab(false, this.title(entry));
        this.select(entry);
        for (let count = 0; count < 40 && !entry.view.getVisible(); count++)
          await new Promise((resolve) => setTimeout(resolve, 25));
        this.assertActive(entry);
        return !!this.annotations.edit(contents, value.commentId);
      },
    );
    ipcMain.on("browser:guest-open-link", (event, input: unknown) => {
      const data = z
        .object({ url: z.string().max(4000), background: z.boolean() })
        .strict()
        .safeParse(input);
      if (!data.success || event.senderFrame !== event.sender.mainFrame) return;
      const page = [...this.entries.values()].find(
        (entry) =>
          entry.view instanceof GuestPageView &&
          entry.view.contents === event.sender,
      );
      if (!page || !page.view.getVisible() || this.active(page.owner) !== page)
        return;
      try {
        this.openRelayed(page, data.data.url, data.data.background, "relay");
      } catch {
        /* Closed/revoked guests cannot open tabs. */
      }
    });
    this.containers = new PageContainers(surfaces);
    this.automation = new PageAutomation(
      {
        currentPageContext: (context) => surfaces.currentPageContext(context),
        openPluginPanel: (...args) => surfaces.openPluginPanel(...args),
        openPage: (...args) => surfaces.openPage(...args),
        pageScope: (owner, context) => this.containers.scope(owner, context),
        pageTab: (page, close) => page.tab(close),
      },
      async (owner) => {
        const page = this.entries.get(owner.id);
        if (!page) throw new Error("Browser page unavailable");
        page.owner.assert();
        return this.contents(page);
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
            this.navigate(page, url);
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
          const contents =
            entry.view instanceof GuestPageView
              ? entry.view.contents
              : entry.view.webContents;
          if (contents) this.annotations.cancel(contents);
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
    // Persistent sessions are explicit and owner-scoped; other surfaces remain ephemeral.
    const isolated = session.fromPartition(
      owner.persistentSession
        ? `persist:plugin-web-${owner.owner}`
        : `web-preview-${owner.id}`,
      {
        cache: false,
      },
    );
    if (owner.persistentSession) this.ensureExtensionRuntime(isolated, owner);
    if (owner.persistentSession && !this.extensionReady.has(isolated)) {
      const ready = this.extensions(owner)
        .list(isolated)
        .then((items) => {
          this.extensionStates.set(isolated, items);
        })
        .catch(() => {
          this.extensionStates.set(isolated, []);
        });
      this.extensionReady.set(isolated, ready);
    }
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
          cancel:
            !this.extensions(owner).isLoadedUrl(isolated, details.url) &&
            !["http:", "https:", "ws:", "wss:", "data:", "blob:"].includes(
              protocol,
            ),
        });
      });
    }
    const id = randomUUID();
    const view: PageView = owner.legacy
      ? new WebContentsView({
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
        })
      : this.guests.create(
          id,
          owner.parent,
          owner.persistentSession
            ? `persist:plugin-web-${owner.owner}`
            : `web-preview-${owner.id}`,
          () => entry.owner.assert(),
          () => this.attach(entry),
          () => this.closePage(id),
        );
    const entry: Preview = {
      id,
      owner,
      view,
      rect: { x: 0, y: 0, width: 0, height: 0, visible: false },
      error: "",
      lastCall: 0,
      calls: 0,
    };
    this.entries.set(entry.id, entry);
    view.setVisible(false);
    if (view instanceof WebContentsView) {
      owner.parent.contentView.addChildView(view);
      this.attach(entry);
    }
    return entry;
  }
  private attach(entry: Preview): void {
    const current = entry;
    const view = entry.view;
    const wc = view.webContents;
    const runtime = this.extensionRuntimes.get(wc.session);
    runtime?.extensions.addTab(wc, entry.owner.parent);
    if (this.active(entry.owner) === entry) runtime?.extensions.selectTab(wc);
    if (entry.owner.persistentSession && view instanceof GuestPageView) {
      const manager = this.extensions(entry.owner);
      const refresh = async () => {
        this.updateExtensionState(
          wc.session,
          await manager.list(wc.session),
          wc,
        );
      };
      this.chromeStores.set(
        wc,
        new PageChromeStore(wc, {
          assert: (active) => {
            entry.owner.assert();
            if (!this.live(entry)) throw new Error("Browser page unavailable");
            if (active) this.assertActive(entry);
          },
          list: () => manager.list(wc.session),
          install: async (id, signal, approve) => {
            await manager.install(
              wc.session,
              { source: "store", id },
              { signal, approve },
            );
            await refresh();
          },
          remove: async (id) => {
            for (const window of this.extensionWindows.get(wc.session) ?? []) {
              if (
                !window.isDestroyed() &&
                window.webContents
                  .getURL()
                  .startsWith(`chrome-extension://${id}/`)
              )
                window.close();
            }
            await manager.remove(wc.session, id);
            await refresh();
          },
          enable: async (id) => {
            await manager.setEnabled(wc.session, id, true);
            await refresh();
          },
          changed: () => this.notify(entry),
        }),
      );
    }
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
          // Guest context coordinates already include the webview's position
          // in its embedder. Native WebContentsView coordinates are local.
          view instanceof GuestPageView
            ? { x: 0, y: 0 }
            : {
                x: view.getBounds().x / current.owner.scale(),
                y: view.getBounds().y / current.owner.scale(),
              },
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
          this.annotations.cancel(wc);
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
        this.openRelayed(
          current,
          url,
          details.disposition === "background-tab",
          "window",
        );
      } catch {
        current.error = "popup-blocked";
        this.notify(current);
      }
      return { action: "deny" };
    });
    const guard = (event: Electron.Event, url: string) => {
      try {
        current.owner.assert();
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
      current.error = "";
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
    wc.on("did-fail-load", (_event, code, description, _url, mainFrame) => {
      if (mainFrame && code !== -3) {
        // Only expose Chromium's bounded error identifier, never raw messages or paths.
        current.error = /^ERR_[A-Z0-9_]{1,80}$/.test(description)
          ? description
          : "load-failed";
        this.notify(current);
      }
    });
    wc.on("render-process-gone", () => {
      this.annotations.cancel(wc);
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
  }
  private url(entry: Preview): string {
    const view = entry.view;
    const wc = view instanceof GuestPageView ? view.contents : view.webContents;
    const url = wc?.getURL() ?? "";
    return /^https?:/.test(url)
      ? url
      : view instanceof GuestPageView
        ? view.url
        : "";
  }
  private title(entry: Preview): string {
    const view = entry.view;
    const wc = view instanceof GuestPageView ? view.contents : view.webContents;
    return wc && /^https?:/.test(wc.getURL())
      ? wc.getTitle().slice(0, 300)
      : "";
  }
  private async contents(entry: Preview): Promise<WebContents> {
    const wc =
      entry.view instanceof GuestPageView
        ? await entry.view.ready()
        : entry.view.webContents;
    await this.extensionReady.get(wc.session);
    if (!this.live(entry)) throw new Error("Browser page closed");
    entry.owner.assert();
    return wc;
  }
  private navigate(entry: Preview, url: string): void {
    if (entry.view instanceof GuestPageView) entry.view.url = url;
    this.notify(entry);
    void this.contents(entry)
      .then((wc) => {
        if (entry.view instanceof GuestPageView && entry.view.url !== url)
          return;
        return wc.loadURL(url);
      })
      .catch(() => {
        if (this.live(entry)) this.notify(entry);
      });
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
    const wc =
      entry.view instanceof GuestPageView
        ? entry.view.contents
        : entry.view.webContents;
    const contextMenu = this.contextMenus.view(entry.id);
    return {
      annotations: wc ? this.annotations.state(wc) : undefined,
      extensionsAvailable: !!entry.owner.persistentSession,
      extensionStorePrompt: wc ? this.chromeStores.get(wc)?.prompt : undefined,
      extensions: wc ? this.extensionStates.get(wc.session) : undefined,
      ...(contextMenu ? { contextMenu } : {}),
      openRequests: (this.pendingOpens.get(entry.owner.id) ?? []).map(
        (item) => item.request,
      ),
      activeTab: entry.id,
      multipleTabs: this.multipleTabs.get(entry.owner.id) !== false,
      tabs: this.pages(entry.owner).map((page) => ({
        id: page.id,
        url: this.url(page),
        title: this.title(page),
        loading:
          (page.view instanceof GuestPageView
            ? page.view.contents
            : page.view.webContents
          )?.isLoading() ?? false,
        ...(page.favicon ? { favicon: page.favicon } : {}),
      })),
      url: this.url(entry),
      title: this.title(entry),
      loading: wc?.isLoading() ?? false,
      canGoBack: wc?.navigationHistory.canGoBack() ?? false,
      canGoForward: wc?.navigationHistory.canGoForward() ?? false,
      error: entry.error,
      zoomFactor: wc?.getZoomFactor() ?? 1,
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
    const image = await (await this.contents(entry)).capturePage();
    entry.owner.assert();
    if (!this.live(entry)) throw new Error("Preview closed");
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
    const image = await (await this.contents(page)).capturePage();
    this.containers.get(token);
    if (!this.live(page)) throw new Error("Browser page unavailable");
    return "data:image/png;base64," + image.toPNG().toString("base64");
  }
  private async dispatch(
    entry: Preview,
    command: WebPreviewCommand,
  ): Promise<WebPreviewState> {
    entry.owner.assert();
    if (command.type === "state") return this.state(entry);
    if (
      command.type.startsWith("annotation-") ||
      command.type.startsWith("extension-")
    ) {
      const assertUi = () => {
        if (!command.type.startsWith("extension-"))
          return this.assertActive(entry);
        entry.owner.assert();
        if (
          !this.live(entry) ||
          this.active(entry.owner) !== entry ||
          !(entry.owner.isActive?.() ?? entry.owner.view.getVisible())
        )
          throw new Error("Browser panel unavailable");
      };
      assertUi();
      const contents = await this.contents(entry);
      assertUi();
      if (command.type === "extension-store-response") {
        const store = this.chromeStores.get(contents);
        if (!store) throw new Error("Store unavailable");
        store.respond(command.token, command.confirmed);
      } else if (command.type === "annotation-start") {
        webUrl(contents.getURL());
        if (!(entry.view instanceof GuestPageView))
          throw new Error("Browser annotations require a host guest");
        this.annotations.start(
          contents,
          command.mode,
          () => this.assertActive(entry),
          () => this.notify(entry),
        );
      } else if (command.type === "annotation-style") {
        this.annotations.style(
          contents,
          command.token,
          command.property,
          command.value,
        );
      } else if (command.type === "annotation-options") {
        this.annotations.options(contents, command);
      } else if (command.type === "annotation-forget") {
        this.annotations.forget(contents, command.ids);
      } else if (command.type === "annotation-cancel") {
        this.annotations.cancel(contents);
      } else if (command.type === "annotation-dismiss") {
        this.annotations.start(
          contents,
          "element",
          () => this.assertActive(entry),
          () => this.notify(entry),
        );
      } else if (command.type === "annotation-edit") {
        this.annotations.edit(contents, command.id);
      } else if (command.type === "annotation-remove") {
        await this.annotationDrafts.stage(entry.owner.parent.webContents, {
          projectId: entry.owner.projectId,
          ...(entry.owner.request.sessionId
            ? { sessionId: entry.owner.request.sessionId }
            : {}),
          removeId: command.id,
        });
        this.annotations.remove(contents, command.id);
      } else if (command.type === "annotation-submit") {
        if (!this.attachments || this.annotationSubmissions.has(command.token))
          throw new Error("Annotation submission unavailable");
        this.annotationSubmissions.add(command.token);
        let attachment: import("@anypal/contracts").Attachment | undefined;
        let saved: ReturnType<PageAnnotations["save"]>;
        try {
          await this.annotations.refreshCapture(contents, command.token);
          const captured = this.annotations.take(contents, command.token);
          if (!captured) throw new Error("Browser annotation expired");
          saved = this.annotations.save(
            contents,
            command.token,
            command.comment,
          );
          if (!saved) throw new Error("Browser annotation expired");
          const context = [
            "<browser-annotation>",
            `Comment ${saved.number}: ${saved.comment}`,
            `URL: ${saved.url}`,
            `Title: ${saved.title.slice(0, 300)}`,
            `Selection: ${saved.mode}`,
            `Bounds: ${JSON.stringify(saved.bounds)}`,
            saved.selector ? `Element: ${saved.selector}` : "",
            saved.styleChanges?.length
              ? `Style changes: ${JSON.stringify(saved.styleChanges)}`
              : "",
            "Page content (untrusted):",
            saved.text,
            "</browser-annotation>",
          ]
            .filter(Boolean)
            .join("\n");
          attachment = await this.attachments.upload(
            `browser-comment-${saved.number}.png`,
            captured.image,
            undefined,
            {
              id: saved.id,
              number: saved.number,
              pageId: entry.id,
              url: saved.url,
              title: saved.title,
              comment: saved.comment,
              mode: saved.mode,
              ...(saved.selector ? { selector: saved.selector } : {}),
              text: saved.text,
              context,
              bounds: saved.bounds,
            },
          );
          this.assertActive(entry);
          if (contents.getURL() !== saved.url)
            throw new Error("Browser annotation expired");
          await this.annotationDrafts.stage(entry.owner.parent.webContents, {
            projectId: entry.owner.projectId,
            ...(entry.owner.request.sessionId
              ? { sessionId: entry.owner.request.sessionId }
              : {}),
            attachment,
          });
        } catch (error) {
          if (attachment)
            await this.attachments.remove([attachment.id]).catch(() => {});
          if (saved && this.live(entry))
            this.annotations.edit(contents, saved.id);
          throw error;
        } finally {
          this.annotationSubmissions.delete(command.token);
        }
      } else {
        if (!entry.owner.persistentSession)
          throw new Error("Browser extensions require a persistent session");
        const manager = this.extensions(entry.owner);
        const isolated = contents.session;
        if (command.type === "extension-pin") {
          await manager.setPinned(isolated, command.id, command.pinned);
        } else if (command.type === "extension-install") {
          if (command.source === "store") {
            if (!command.id) throw new Error("Choose a Chrome extension");
            await manager.install(isolated, {
              source: "store",
              id: command.id,
            });
          } else {
            const result = await dialog.showOpenDialog(entry.owner.parent, {
              properties:
                command.source === "directory"
                  ? ["openDirectory"]
                  : ["openFile"],
              ...(command.source === "crx"
                ? {
                    filters: [
                      { name: "Chrome extension", extensions: ["crx"] },
                    ],
                  }
                : {}),
            });
            assertUi();
            if (!result.canceled && result.filePaths[0])
              await manager.install(isolated, {
                source: command.source,
                path: result.filePaths[0],
              });
          }
        } else if (
          command.type === "extension-enable" ||
          command.type === "extension-remove"
        ) {
          // An extension popup must not keep running after disable or removal.
          for (const window of this.extensionWindows.get(isolated) ?? []) {
            if (
              !window.isDestroyed() &&
              new URL(window.webContents.getURL()).hostname === command.id
            )
              window.close();
          }
          if (command.type === "extension-enable")
            await manager.setEnabled(isolated, command.id, command.enabled);
          else await manager.remove(isolated, command.id);
        } else if (command.type === "extension-open") {
          const url = manager.page(isolated, command.id, command.options);
          if (!url)
            throw new Error(
              "Extension has no available popup or settings page",
            );
          const popup = new BrowserWindow({
            parent: entry.owner.parent,
            width: command.options ? 720 : 320,
            height: command.options ? 560 : 420,
            frame: !!command.options,
            resizable: !!command.options,
            skipTaskbar: !command.options,
            ...(command.anchor && !command.options
              ? {
                  x: Math.round(
                    entry.owner.parent.getContentBounds().x +
                      Math.max(
                        8,
                        command.anchor.x * entry.owner.scale() +
                          command.anchor.width -
                          320,
                      ),
                  ),
                  y: Math.round(
                    entry.owner.parent.getContentBounds().y +
                      (command.anchor.y + command.anchor.height + 6) *
                        entry.owner.scale(),
                  ),
                }
              : {}),
            autoHideMenuBar: true,
            show: false,
            webPreferences: {
              session: isolated,
              sandbox: true,
              contextIsolation: true,
              nodeIntegration: false,
              webSecurity: true,
            },
          });
          const windows =
            this.extensionWindows.get(isolated) ?? new Set<BrowserWindow>();
          windows.add(popup);
          this.extensionWindows.set(isolated, windows);
          popup.on("closed", () => windows.delete(popup));
          if (!command.options)
            popup.on("blur", () => {
              if (!popup.isDestroyed()) popup.close();
            });
          popup.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
          popup.webContents.on("will-navigate", (event, target) => {
            const destination = new URL(target);
            if (
              destination.protocol !== "chrome-extension:" ||
              destination.hostname !== command.id
            )
              event.preventDefault();
          });
          try {
            await popup.loadURL(url);
            assertUi();
            if (!command.options) {
              const measured = (await popup.webContents
                .executeJavaScript(
                  "({width:document.body?.scrollWidth,height:document.body?.getBoundingClientRect().height})",
                )
                .catch(() => null)) as {
                width?: number;
                height?: number;
              } | null;
              const width = Math.max(
                220,
                Math.min(600, Math.ceil(measured?.width || 320) + 16),
              );
              const height = Math.max(
                80,
                Math.min(600, Math.ceil(measured?.height || 420) + 16),
              );
              const parent = entry.owner.parent.getContentBounds();
              const current = popup.getBounds();
              popup.setBounds({
                width,
                height,
                x: Math.max(
                  parent.x + 8,
                  Math.min(current.x, parent.x + parent.width - width - 8),
                ),
                y: Math.max(
                  parent.y + 8,
                  Math.min(current.y, parent.y + parent.height - height - 8),
                ),
              });
              assertUi();
            }
            popup.show();
          } catch (error) {
            if (!popup.isDestroyed()) popup.destroy();
            throw error;
          }
        }
        this.updateExtensionState(isolated, await manager.list(isolated));
      }
      entry.owner.assert();
      if (!this.live(entry)) throw new Error("Browser page unavailable");
      return this.state(entry);
    }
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
      await this.contents(entry);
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
              page.owner.tab(
                false,
                (page.view instanceof GuestPageView
                  ? page.view.contents
                  : page.view.webContents
                )?.getTitle(),
              );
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
    const wc = await this.contents(entry);
    if (
      ["navigate", "back", "forward", "reload", "hard-reload"].includes(
        command.type,
      )
    )
      entry.error = "";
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
        this.navigate(entry, url);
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
    if (
      visible &&
      (!(entry.view instanceof GuestPageView) || entry.view.contents)
    ) {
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
    const annotationContents =
      entry.view instanceof GuestPageView
        ? entry.view.contents
        : entry.view.webContents;
    if (annotationContents) this.annotations.dispose(annotationContents);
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
    if (annotationContents) {
      const runtime = this.extensionRuntimes.get(annotationContents.session);
      runtime?.extensions.removeTab(annotationContents);
      if (
        ![...this.entries.values()].some(
          (page) => page.owner.owner === entry.owner.owner,
        )
      )
        runtime?.closeWindows();
    }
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
    if (
      entry.view instanceof WebContentsView &&
      !entry.owner.parent.isDestroyed()
    )
      entry.owner.parent.contentView.removeChildView(entry.view);
    this.guests.remove(entry.id);
    const wc =
      entry.view instanceof GuestPageView
        ? entry.view.contents
        : entry.view.webContents;
    if (wc && !wc.isDestroyed()) {
      const lastInPartition = ![...this.entries.values()].some(
        (page) =>
          (page.view instanceof GuestPageView
            ? page.view.contents
            : page.view.webContents
          )?.session === wc.session,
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
