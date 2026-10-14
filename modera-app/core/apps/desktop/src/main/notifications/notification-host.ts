import {
  BrowserWindow,
  ipcMain,
  Notification,
  WebContentsView,
  type WebContents,
} from "electron";
import { join } from "node:path";
import type { NotificationRecord } from "@modera/contracts";
import { z } from "zod";
import type { NotificationService } from "./notification-service";
import { notificationDelivery } from "./notification-policy";

/** Native overlays stay above sandboxed plugin views, with only their actual card bounds capturing input. */
export class NotificationHost {
  suspend(): void {
    for (const window of this.overlays.keys()) this.hide(window);
    for (const delivery of this.desktop.values()) delivery.notification.close();
    this.desktop.clear();
    this.queue.clear();
  }
  private overlays = new Map<
    BrowserWindow,
    {
      view: WebContentsView;
      mode: "center" | "preview" | "banner";
      item?: NotificationRecord | undefined;
      bannerHeight?: number;
    }
  >();
  private anchors = new Map<
    number,
    { x: number; y: number; width: number; height: number }
  >();
  private setAnchor(window: BrowserWindow, value: unknown) {
    const parsed = z
      .object({
        x: z.number().finite(),
        y: z.number().finite(),
        width: z.number().finite().nonnegative(),
        height: z.number().finite().nonnegative(),
      })
      .optional()
      .parse(value);
    if (parsed) this.anchors.set(window.webContents.id, parsed);
    else this.anchors.delete(window.webContents.id);
  }
  private contexts = new Map<
    number,
    { projectId?: string | undefined; sessionId?: string | undefined }
  >();
  private focusTracked = new WeakSet<BrowserWindow>();
  private desktop = new Map<
    string,
    { notification: Notification; pending: boolean }
  >();
  private queue = new Map<BrowserWindow, NotificationRecord[]>();
  private lastReminder = new Map<string, number>();
  private previewTimers = new Map<
    BrowserWindow,
    ReturnType<typeof setTimeout>
  >();
  constructor(
    private readonly service: NotificationService,
    private readonly navigate: (
      window: BrowserWindow,
      record: NotificationRecord,
    ) => Promise<void>,
    private readonly rendererUrl?: string,
    private readonly authenticated: () => boolean = () => true,
  ) {
    service.subscribe((snapshot, item) => {
      if (!this.authenticated()) return;
      for (const window of BrowserWindow.getAllWindows()) {
        if (window.isDestroyed()) continue;
        window.webContents.send("notifications:changed", snapshot);
        const overlay = this.overlays.get(window);
        if (overlay) {
          if (snapshot.preferences.doNotDisturb && overlay.mode === "banner")
            this.hide(window);
          this.queue.set(
            window,
            (this.queue.get(window) ?? []).filter((item) =>
              snapshot.items.some(
                (current) =>
                  current.id === item.id &&
                  (!current.read || current.pending) &&
                  (!item.pending || current.pending),
              ),
            ),
          );
          const current =
            overlay.item &&
            snapshot.items.find((record) => record.id === overlay.item!.id);
          if (
            overlay.mode === "banner" &&
            (!current ||
              (current.read && !current.pending) ||
              (overlay.item?.pending && !current.pending))
          )
            this.hide(window, true);
          else overlay.view.webContents.send("notifications:overlay-changed");
        }
      }
      for (const [id, delivery] of this.desktop) {
        const record = snapshot.items.find((item) => item.id === id);
        if (
          !record ||
          (record.read && !record.pending) ||
          (record.pending === false && delivery.pending)
        ) {
          delivery.notification.close();
          this.desktop.delete(id);
        }
      }
      if (!item) return;
      const focused = BrowserWindow.getFocusedWindow();
      const context = focused
        ? this.contexts.get(focused.webContents.id)
        : undefined;
      const delivery = notificationDelivery(item, snapshot.preferences, {
        focused: !!focused,
        ...context,
      });
      if (delivery === "desktop" && Notification.isSupported()) {
        const now = Date.now();
        if (now - (this.lastReminder.get(item.source) ?? 0) < 1000) return;
        this.lastReminder.set(item.source, now);
        // No model response, tool arguments or filenames on the lock screen by default.
        const notice = new Notification({
          title: item.title,
          body: `${item.sourceLabel} · 打开 Modera 查看详情`,
          silent: !snapshot.preferences.sound,
        });
        this.desktop.set(item.id, {
          notification: notice,
          pending: item.pending,
        });
        notice.on("click", () => {
          const window = BrowserWindow.getAllWindows().find(
            (window) => !window.isDestroyed(),
          );
          if (!window) return;
          window.restore();
          window.show();
          window.focus();
          void this.open(window, item.id).catch((error) =>
            console.warn("Notification navigation failed", error),
          );
        });
        notice.on("failed", () => this.desktop.delete(item.id));
        notice.on("close", () => this.desktop.delete(item.id));
        notice.show();
      }
    });
  }
  raise(window: BrowserWindow) {
    const overlay = this.overlays.get(window);
    if (overlay?.view.getVisible())
      window.contentView.addChildView(overlay.view);
  }
  isViewingConversation(projectId: string, sessionId: string) {
    return BrowserWindow.getAllWindows().some((window) => {
      const context = this.contexts.get(window.webContents.id);
      return (
        !window.isDestroyed() &&
        window.isFocused() &&
        context?.projectId === projectId &&
        context.sessionId === sessionId
      );
    });
  }
  private cancelPreviewTimer(window: BrowserWindow) {
    clearTimeout(this.previewTimers.get(window));
    this.previewTimers.delete(window);
  }
  private dismissBanner(window: BrowserWindow, id: string) {
    const overlay = this.overlays.get(window);
    if (overlay?.mode !== "banner") return;
    this.queue.set(
      window,
      (this.queue.get(window) ?? []).filter((item) => item.id !== id),
    );
    if (overlay.item?.id === id) {
      const next = this.queue.get(window)?.shift();
      if (!next) {
        this.hide(window);
        return;
      }
      overlay.item = next;
    }
    overlay.view.webContents.send("notifications:overlay-changed");
  }
  private hide(window: BrowserWindow, next = false) {
    this.cancelPreviewTimer(window);
    const overlay = this.overlays.get(window);
    const restoreFocus = overlay?.view.webContents.isFocused();
    overlay?.view.setVisible(false);
    const hasNext =
      next &&
      overlay?.mode === "banner" &&
      (this.queue.get(window)?.length ?? 0) > 0;
    if (restoreFocus && !hasNext && !window.isDestroyed())
      window.webContents.focus();
    if (!next) this.queue.delete(window);
    if (next && overlay?.mode === "banner") {
      const item = this.queue.get(window)?.shift();
      if (item) this.show(window, "banner", item);
    }
  }
  private layout(window: BrowserWindow) {
    const overlay = this.overlays.get(window);
    if (!overlay) return;
    const [width = 880, height = 600] = window.getContentSize();
    const panelWidth = Math.max(1, Math.min(400, width - 80));
    const panelHeight =
      overlay.mode === "center"
        ? Math.min(570, height - 100)
        : Math.min(overlay.bannerHeight ?? 190, height - 100);
    const anchor =
      overlay.mode !== "banner"
        ? this.anchors.get(window.webContents.id)
        : undefined;
    overlay.view.setBounds({
      // Keep the native overlay outside the activity rail so it cannot steal bell hover.
      x: anchor
        ? Math.max(
            48,
            Math.min(
              anchor.x + anchor.width - panelWidth,
              width - panelWidth - 8,
            ),
          )
        : overlay.mode !== "banner"
          ? 64
          : width - panelWidth - 16,
      y: anchor
        ? Math.max(
            8,
            Math.min(anchor.y + anchor.height + 8, height - panelHeight - 8),
          )
        : height - panelHeight - (overlay.mode !== "banner" ? 70 : 16),
      width: panelWidth,
      height: panelHeight,
    });
  }
  private show(
    window: BrowserWindow,
    mode: "center" | "preview" | "banner",
    item?: NotificationRecord,
  ) {
    if (!this.authenticated()) return;
    this.cancelPreviewTimer(window);
    let overlay = this.overlays.get(window);
    if (!overlay) {
      const view = new WebContentsView({
        webPreferences: {
          preload: join(__dirname, "../preload/index.cjs"),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      view.setBackgroundColor("#00000000");
      view.setVisible(false);
      overlay = { view, mode, item };
      this.overlays.set(window, overlay);
      window.contentView.addChildView(view);
      view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      if (this.rendererUrl)
        void view.webContents.loadURL(
          `${this.rendererUrl.split("#")[0]}#notification-overlay`,
        );
      else
        void view.webContents.loadFile(
          join(__dirname, "../renderer/index.html"),
          { hash: "notification-overlay" },
        );
      window.on("resize", () => this.layout(window));
      window.on("blur", () => this.hide(window));
      const hostId = window.webContents.id;
      window.once("closed", () => {
        if (!view.webContents.isDestroyed()) view.webContents.close();
        this.overlays.delete(window);
        this.contexts.delete(hostId);
        this.anchors.delete(hostId);
        this.queue.delete(window);
        this.cancelPreviewTimer(window);
      });
    }
    // Reading history must never be interrupted by a fresh toast.
    if (
      overlay.mode !== "banner" &&
      overlay.view.getVisible() &&
      mode === "banner"
    )
      return;
    if (
      overlay.mode === "banner" &&
      overlay.view.getVisible() &&
      mode === "banner" &&
      overlay.item
    ) {
      const queue = this.queue.get(window) ?? [];
      if (item && !queue.some((record) => record.id === item.id))
        queue.push(item);
      // Overflow remains available in the inbox, not as an endless popup sequence.
      this.queue.set(window, queue.slice(-3));
      overlay.view.webContents.send("notifications:overlay-changed");
      return;
    }
    overlay.mode = mode;
    overlay.item = item;
    if (mode !== "banner") this.queue.delete(window);
    this.layout(window);
    this.raise(window);
    overlay.view.setVisible(true);
    window.contentView.addChildView(overlay.view);
    overlay.view.webContents.send("notifications:overlay-changed");
    if (mode === "center") overlay.view.webContents.focus();
  }
  private parent(sender: WebContents): BrowserWindow {
    for (const [window, overlay] of this.overlays)
      if (overlay.view.webContents === sender) return window;
    const window = BrowserWindow.fromWebContents(sender);
    if (!window || window.webContents !== sender)
      throw Error("Host renderer required");
    return window;
  }
  private async open(window: BrowserWindow, id: string) {
    const item = this.service.snapshot().items.find((item) => item.id === id);
    if (!item) throw Error("消息已不存在");
    if (item.target) await this.navigate(window, item);
    await this.service.mutate((next) => {
      const item = next.items.find((item) => item.id === id);
      if (item) item.read = true;
    });
    this.hide(window);
  }
  register() {
    const guard = (event: Electron.IpcMainInvokeEvent) => {
      if (event.senderFrame !== event.sender.mainFrame)
        throw Error("Top frame required");
      return this.parent(event.sender);
    };
    ipcMain.handle("notifications:snapshot", (event) => {
      guard(event);
      return this.service.snapshot();
    });
    ipcMain.handle("notifications:action", (event, id, actionId, values) => {
      guard(event);
      z.string().uuid().parse(id);
      z.string().min(1).max(200).parse(actionId);
      return this.service.action(id, actionId, values);
    });
    ipcMain.handle("notifications:change", async (event, id, operation) => {
      const window = guard(event);
      z.string().uuid().parse(id);
      const op = z.enum(["read", "remove", "open"]).parse(operation);
      if (op === "open") return this.open(window, id);
      await this.service.mutate((next) => {
        const item = next.items.find((item) => item.id === id);
        if (!item) return;
        if (op === "remove" && item.pending)
          throw Error("待处理消息不能删除，请先前往处理");
        if (op === "read") item.read = true;
        else next.items = next.items.filter((item) => item.id !== id);
      });
    });
    ipcMain.handle("notifications:read-all", (event) => {
      guard(event);
      return this.service.mutate((next) =>
        next.items.forEach((item) => {
          item.read = true;
        }),
      );
    });
    ipcMain.handle("notifications:clear-read", (event) => {
      guard(event);
      return this.service.mutate((next) => {
        next.items = next.items.filter((item) => !item.read || item.pending);
      });
    });
    ipcMain.handle("notifications:preferences", (event, input) => {
      guard(event);
      const preferences = z
        .object({
          desktop: z.boolean(),
          sound: z.boolean(),
          doNotDisturb: z.boolean(),
          mutedSources: z.array(z.string().max(200)).max(200),
        })
        .strict()
        .parse(input);
      return this.service.mutate((next) => {
        next.preferences = preferences;
      });
    });
    ipcMain.handle("notifications:context", (event, input) => {
      const window = guard(event);
      this.contexts.set(
        event.sender.id,
        z
          .object({
            projectId: z.string().optional(),
            sessionId: z.string().optional(),
          })
          .strict()
          .parse(input),
      );
      const markViewed = () => {
        const context = this.contexts.get(window.webContents.id);
        if (
          !window.isDestroyed() &&
          window.isFocused() &&
          context?.projectId &&
          context.sessionId
        )
          return this.service.markConversationRead(
            context.projectId,
            context.sessionId,
          );
      };
      if (!this.focusTracked.has(window)) {
        this.focusTracked.add(window);
        window.on("focus", () => {
          void markViewed()?.catch((error) =>
            console.warn("Notification read sync failed", error),
          );
        });
      }
      return markViewed();
    });
    ipcMain.handle("notifications:center", (event, open, anchor) => {
      const window = guard(event);
      if (z.boolean().parse(open)) {
        this.setAnchor(window, anchor);
        this.show(window, "center");
      } else this.hide(window);
    });
    ipcMain.handle("notifications:preview", (event, raw, anchor) => {
      const window = guard(event);
      const open = z.boolean().parse(raw);
      this.cancelPreviewTimer(window);
      const overlay = this.overlays.get(window);
      if (open) {
        this.setAnchor(window, anchor);
        if (overlay?.view.getVisible()) {
          this.layout(window);
          return;
        }
        this.show(window, "preview");
      } else if (overlay?.mode === "preview") {
        // Bridge the gap between the main renderer's bell and the native preview view.
        this.previewTimers.set(
          window,
          setTimeout(() => {
            if (this.overlays.get(window)?.mode === "preview")
              this.hide(window);
          }, 180),
        );
      }
    });
    ipcMain.handle("notifications:settings", (event) => {
      const window = guard(event);
      this.hide(window);
      window.webContents.send("notifications:navigate", {
        target: { type: "settings", section: "notifications" },
      });
    });
    ipcMain.handle("notifications:fit-banner", (event, raw) => {
      const window = guard(event);
      const overlay = this.overlays.get(window);
      if (!overlay || overlay.view.webContents !== event.sender)
        throw Error("Notification overlay required");
      if (overlay.mode === "center") return;
      overlay.bannerHeight = z.number().int().min(80).max(570).parse(raw);
      this.layout(window);
    });
    ipcMain.handle("notifications:dismiss", (event, raw) => {
      const window = guard(event);
      if (raw === undefined) this.hide(window);
      else this.dismissBanner(window, z.string().uuid().parse(raw));
    });
    ipcMain.handle("notifications:overlay", (event) => {
      const overlay = this.overlays.get(guard(event));
      if (!overlay || event.sender !== overlay.view.webContents)
        throw Error("Notification overlay required");
      return {
        mode: overlay.mode,
        item:
          overlay.item &&
          this.service
            .snapshot()
            .items.find((item) => item.id === overlay.item!.id),
        queued: this.queue.get(guard(event))?.length ?? 0,
        banners: [overlay.item, ...(this.queue.get(guard(event)) ?? [])]
          .filter((item): item is NotificationRecord => !!item)
          .flatMap((item) =>
            this.service
              .snapshot()
              .items.filter((current) => current.id === item.id),
          ),
        snapshot: this.service.snapshot(),
      };
    });
    ipcMain.on("notifications:outside", (event) => {
      // The event never grants data access to plugin surfaces; it can only dismiss an overlay.
      const window = BrowserWindow.getAllWindows().find(
        (window) =>
          window.webContents === event.sender ||
          window.contentView.children.some(
            (view) =>
              view instanceof WebContentsView &&
              view.webContents === event.sender,
          ),
      );
      if (
        window &&
        this.overlays.get(window)?.view.webContents !== event.sender
      )
        this.hide(window);
    });
  }
}
