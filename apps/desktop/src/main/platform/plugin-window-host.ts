import { appIcon } from "../window/app-icon";
import { migrateBrowserStorage } from "../infrastructure/browser-storage-migration";
import { hostIpcResult } from "../ipc/host-ipc-result";
import { withNativeWindow } from "./native-window-context";
import { NativeTray } from "./native-tray";
import { setTaskbarBadge } from "../window/taskbar-badge";
import { readClipboardText, writeClipboardText } from "./clipboard";
import type { PlatformTrayItem } from "@yomni/contracts/platform-tray";
import type { EventEmitter } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import {
  app,
  ipcMain,
  protocol,
  dialog,
  nativeTheme,
  WebContentsView,
  type WebContents,
  type BrowserWindow,
  type IpcMainInvokeEvent,
} from "electron";
import { z } from "zod";
import {
  FrontendServiceBroker,
  frontendServiceCallSchema,
  frontendServiceOpenSchema,
  frontendServiceChannelSchema,
  ServiceError,
} from "@yomni/plugin-host";
import type { ServiceBinding, ServiceCallScope } from "@yomni/contracts";
import type { PlatformWindowState } from "@yomni/contracts/platform-window";

export interface WindowFrontend {
  readonly owner: string;
  readonly frontend: string;
  readonly entry: string;
  readonly signal: AbortSignal;
  read(path: string): Promise<{ body: Uint8Array; mime: string }>;
}
export interface WindowFrontendPorts {
  readonly userData?: string;
  select(slot: string): WindowFrontend | undefined;
  frontend?(owner: string, name: string): WindowFrontend;
  readonly preload?: string;
  readonly delivery?: import("./window-delivery").WindowDelivery;
  handle(
    owner: string,
    alias: string,
    scope?: ServiceCallScope,
    binding?: ServiceBinding,
  ): Promise<import("@yomni/contracts").ServiceHandle>;
  changed(listener: () => void): () => void;
}
interface Page {
  readonly key: object;
  readonly origin: string;
  readonly window: BrowserWindow;
  readonly contents: WebContents;
  input: unknown;
  readonly onRelease?: () => void;
  readonly frontend: WindowFrontend;
  readonly controller: AbortController;
  readonly signal: AbortSignal;
}

/** Selects declared UI contributions and carries their assets/data to native windows. */
export class PluginWindowHost {
  private readonly broker = new FrontendServiceBroker();
  private readonly pages = new Map<number, Page>();
  private readonly releasedPages = new WeakMap<WebContents, AbortSignal>();
  private readonly windows = new Map<BrowserWindow, string>();
  private readonly windowInputs = new WeakMap<BrowserWindow, unknown>();
  private readonly overlays = new Map<
    string,
    { parent: Page; view: WebContentsView }
  >();
  private readonly stopChanges: () => void;
  private readonly closeListeners = new WeakSet<BrowserWindow>();
  private readonly closing = new WeakSet<BrowserWindow>();
  private readonly tray = new NativeTray();
  private quitting = false;
  beginQuit(): void {
    this.quitting = true;
  }
  private readonly beforeQuit = () => this.beginQuit();
  private readonly themeChanged = () => {
    if (process.platform !== "darwin") {
      for (const window of new Set(
        [...this.pages.values()].map((page) => page.window),
      ))
        if (!window.isDestroyed()) window.setIcon(appIcon());
    }
    for (const page of this.pages.values())
      if (!page.window.isDestroyed())
        page.contents.send(
          "yomni.application.system-theme.changed",
          nativeTheme.shouldUseDarkColors ? "dark" : "light",
        );
  };
  private readonly pointer = (event: Electron.IpcMainEvent) => {
    const sender = event.sender;
    const nativePage =
      this.pages.get(sender.id) ??
      this.pages.get(sender.hostWebContents?.id ?? -1);
    const window =
      nativePage?.window ??
      [...this.windows.keys()].find((candidate) =>
        candidate.contentView.children.some(
          (child) => "webContents" in child && child.webContents === sender,
        ),
      );
    if (!window || sender === window.webContents) return;
    for (const [id, overlay] of this.overlays) {
      if (
        overlay.parent.window === window &&
        overlay.view.webContents !== sender &&
        !overlay.parent.contents.isDestroyed()
      )
        overlay.parent.contents.send("yomni.application.overlay.outside", { id });
    }
  };
  constructor(private readonly ports: WindowFrontendPorts) {
    ipcMain.on("yomni.platform.pointer", this.pointer);
    app.on("before-quit", this.beforeQuit);
    protocol.handle("yomni-application", async (request) => {
      const url = new URL(request.url);
      if (url.pathname === "/.yomni-migrate")
        return new Response("<!doctype html><meta charset=utf-8>", { headers: { "Content-Type": "text/html" } });
      const page = [...this.pages.values()].find(
        (item) => item.origin === url.hostname,
      );
      if (!page || page.signal.aborted)
        return new Response("Frontend unavailable", { status: 404 });
      try {
        const asset = await page.frontend.read(
          decodeURIComponent(url.pathname.slice(1)) || page.frontend.entry,
        );
        page.signal.throwIfAborted();
        return new Response(new Uint8Array(asset.body), {
          headers: { "Content-Type": asset.mime },
        });
      } catch {
        return new Response("Asset unavailable", { status: 404 });
      }
    });
    const source = (event: IpcMainInvokeEvent) => {
      const page = this.page(event);
      return {
        key: page.key,
        signal: page.signal,
        scope: {},
        handle: (
          alias: string,
          binding?: ServiceBinding,
          scope?: ServiceCallScope,
        ) => this.ports.handle(page.frontend.owner, alias, scope, binding),
      };
    };
    ipcMain.handle("yomni.application.service.call", (event, input) =>
      hostIpcResult(() =>
        withNativeWindow(this.page(event).window, () =>
          this.broker.call(
            source(event),
            frontendServiceCallSchema.parse(input),
          ),
        ),
      ),
    );
    ipcMain.handle("yomni.application.service.open", (event, input) =>
      hostIpcResult(() =>
        withNativeWindow(this.page(event).window, () =>
          this.broker.open(
            source(event),
            frontendServiceOpenSchema.parse(input),
          ),
        ),
      ),
    );
    ipcMain.handle("yomni.application.service.next", (event, input) =>
      hostIpcResult(() =>
        withNativeWindow(this.page(event).window, () =>
          this.broker.next(
            source(event),
            frontendServiceChannelSchema.parse(input).id,
          ),
        ),
      ),
    );
    ipcMain.handle("yomni.application.service.close", (event, input) =>
      hostIpcResult(() => {
        const { id } = frontendServiceChannelSchema.parse(input);
        if (
          !this.pages.has(event.sender.id) &&
          this.releasedPages.get(event.sender)?.aborted
        )
          return;
        return withNativeWindow(this.page(event).window, () =>
          this.broker.close(source(event), id),
        );
      }),
    );
    ipcMain.handle("yomni.application.delivery-response", (event, raw) => {
      const page = this.page(event);
      const { id, result } = z
        .object({ id: z.string().uuid(), result: z.unknown() })
        .strict()
        .parse(raw);
      this.ports.delivery?.respond(page.contents, id, result);
    });
    ipcMain.handle("yomni.application.window", (event, input) => {
      const { window } = this.page(event);
      const { operation } = z
        .object({
          operation: z.enum([
            "state",
            "minimize",
            "maximize",
            "restore",
            "close",
            "show",
            "hide",
          ]),
        })
        .strict()
        .parse(input);
      if (operation === "state") return this.state(window);
      if (operation === "show") {
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
        return;
      }
      window[operation]();
    });
    ipcMain.handle("yomni.application.close-listen", (event, raw) => {
      const { window } = this.page(event);
      const { active } = z.object({ active: z.boolean() }).strict().parse(raw);
      if (active) this.closeListeners.add(window);
      else this.closeListeners.delete(window);
    });
    ipcMain.handle("yomni.application.close-choice", (event, raw) => {
      const { window } = this.page(event);
      const { choice } = z
        .object({ choice: z.enum(["close", "hide", "cancel"]) })
        .strict()
        .parse(raw);
      if (choice === "hide") window.hide();
      else if (choice === "close") {
        this.closing.add(window);
        window.close();
      }
    });
    ipcMain.handle("yomni.application.badge", (event, raw) => {
      const { window } = this.page(event);
      const { count, description } = z
        .object({
          count: z.number().int().nonnegative(),
          description: z.string().optional(),
        })
        .strict()
        .parse(raw);
      setTaskbarBadge(window, count, description);
    });
    const trayItem: z.ZodType<PlatformTrayItem> = z.lazy(() =>
      z
        .object({
          id: z.string().optional(),
          label: z.string().optional(),
          enabled: z.boolean().optional(),
          checked: z.boolean().optional(),
          radio: z.boolean().optional(),
          separator: z.boolean().optional(),
          submenu: z.array(trayItem).optional(),
        })
        .strict(),
    );
    ipcMain.handle("yomni.application.tray", (event, raw) => {
      const page = this.page(event);
      const request = z
        .discriminatedUnion("operation", [
          z
            .object({
              operation: z.literal("set"),
              input: z
                .object({ tooltip: z.string(), menu: z.array(trayItem) })
                .strict(),
            })
            .strict(),
          z.object({ operation: z.literal("clear") }).strict(),
        ])
        .parse(raw);
      if (request.operation === "clear") {
        this.tray.clear(page.window);
        return;
      }
      return this.tray.set(page.window, page.signal, request.input);
    });
    ipcMain.handle("yomni.application.clipboard", (event, input) => {
      this.page(event);
      const value = z
        .discriminatedUnion("operation", [
          z.object({ operation: z.literal("readText") }).strict(),
          z
            .object({ operation: z.literal("writeText"), text: z.string() })
            .strict(),
        ])
        .parse(input);
      if (value.operation === "readText") return readClipboardText();
      return writeClipboardText(value.text);
    });
    ipcMain.handle("yomni.application.info", (event) => {
      this.page(event);
      return {
        platform: process.platform,
        version: app.getVersion(),
        locale: app.getLocale(),
      };
    });
    ipcMain.handle("yomni.application.input", (event) => this.page(event).input);
    ipcMain.handle("yomni.application.overlay", (event, raw) =>
      this.overlay(event, raw),
    );
    ipcMain.handle("yomni.application.zoom", (event, raw) => {
      const { window } = this.page(event);
      const input = z
        .discriminatedUnion("operation", [
          z.object({ operation: z.literal("read") }).strict(),
          z
            .object({
              operation: z.literal("write"),
              value: z.number().positive(),
            })
            .strict(),
        ])
        .parse(raw);
      if (input.operation === "read") return window.webContents.getZoomFactor();
      window.webContents.setZoomFactor(input.value);
    });
    ipcMain.handle("yomni.application.appearance", (event, raw) => {
      const { window } = this.page(event);
      const input = z
        .object({
          backgroundColor: z.string(),
          titleBar: z
            .object({
              color: z.string(),
              symbolColor: z.string(),
              height: z.number().positive().optional(),
            })
            .strict(),
        })
        .strict()
        .parse(raw);
      window.setBackgroundColor(input.backgroundColor);
      window.setTitleBarOverlay({
        color: input.titleBar.color,
        symbolColor: input.titleBar.symbolColor,
        ...(input.titleBar.height === undefined
          ? {}
          : { height: input.titleBar.height }),
      });
    });
    ipcMain.handle("yomni.application.system-theme", (event) => {
      this.page(event);
      return nativeTheme.shouldUseDarkColors ? "dark" : "light";
    });
    ipcMain.handle("yomni.application.dialog", async (event, raw) => {
      const { window } = this.page(event);
      const request = z
        .discriminatedUnion("operation", [
          z
            .object({
              operation: z.literal("pickPaths"),
              input: z
                .object({
                  kind: z.enum(["file", "directory"]),
                  multiple: z.boolean().optional(),
                  title: z.string().optional(),
                  filters: z
                    .array(
                      z
                        .object({
                          name: z.string(),
                          extensions: z.array(z.string()),
                        })
                        .strict(),
                    )
                    .optional(),
                })
                .strict(),
            })
            .strict(),
          z
            .object({
              operation: z.literal("saveFile"),
              input: z
                .object({ name: z.string(), bytes: z.instanceof(Uint8Array) })
                .strict(),
            })
            .strict(),
        ])
        .parse(raw);
      if (request.operation === "pickPaths") {
        const { kind, multiple, title, filters } = request.input;
        const result = await dialog.showOpenDialog(window, {
          ...(title === undefined ? {} : { title }),
          ...(filters ? { filters } : {}),
          properties: [
            kind === "directory" ? "openDirectory" : "openFile",
            ...(multiple ? ["multiSelections" as const] : []),
          ],
        });
        return result.canceled ? [] : result.filePaths;
      }
      const result = await dialog.showSaveDialog(window, {
        defaultPath: request.input.name,
      });
      if (result.canceled || !result.filePath) return false;
      await writeFile(result.filePath, request.input.bytes);
      return true;
    });
    nativeTheme.on("updated", this.themeChanged);
    this.stopChanges = ports.changed(() => this.refresh());
  }
  available(slot: string): boolean {
    return this.ports.select(slot) !== undefined;
  }
  has(window: BrowserWindow): boolean {
    return this.pages.has(window.webContents.id);
  }
  signal(contents: WebContents): AbortSignal {
    const signal =
      this.pages.get(contents.id)?.signal ?? this.releasedPages.get(contents);
    // Late requests from a page we actually released retain its cancellation
    // reason. A WebContents that never belonged to this host still fails.
    if (!signal) throw new Error("Application frontend unavailable");
    return signal;
  }
  /** Native launch data is opaque to the host; the selected application owns its meaning. */
  setInput(window: BrowserWindow, input: unknown): void {
    this.windowInputs.set(window, input);
    const page = this.pages.get(window.webContents.id);
    if (!page || page.signal.aborted || window.isDestroyed()) return;
    page.input = input;
    page.contents.send("yomni.application.input.changed", input);
  }
  async loadChild(
    parent: BrowserWindow,
    window: BrowserWindow,
    name: string,
  ): Promise<void> {
    const page = this.pages.get(parent.webContents.id);
    if (!page || !this.ports.frontend)
      throw new Error("Declare a frontend for this popup window");
    page.signal.throwIfAborted();
    const frontend = this.ports.frontend(page.frontend.owner, name);
    const id = window.webContents.id;
    window.once("closed", () => this.release(id));
    await this.mount(window, frontend, page.signal);
  }
  attach(window: BrowserWindow, slot: string): void {
    this.windows.set(window, slot);
    const notify = () => {
      if (!window.isDestroyed())
        window.webContents.send(
          "yomni.application.window.changed",
          this.state(window),
        );
    };
    for (const name of [
      "maximize",
      "unmaximize",
      "enter-full-screen",
      "leave-full-screen",
      "focus",
      "blur",
      "show",
      "hide",
    ] as const)
      (window as EventEmitter).on(name, notify);
    const senderId = window.webContents.id;
    window.on("close", (event) => {
      if (
        this.quitting ||
        this.closing.delete(window) ||
        !this.closeListeners.has(window)
      )
        return;
      const page = this.pages.get(senderId);
      if (!page || page.signal.aborted) return;
      event.preventDefault();
      window.webContents.send("yomni.application.close-requested");
    });
    window.once("closed", () => {
      this.windows.delete(window);
      this.release(senderId);
    });
    this.load(window, slot);
  }
  private refresh(): void {
    if (this.quitting) return;
    for (const [window, slot] of this.windows) this.load(window, slot);
  }
  private load(window: BrowserWindow, slot: string): void {
    if (window.isDestroyed()) return;
    const frontend = this.ports.select(slot);
    const current = this.pages.get(window.webContents.id);
    if (
      current &&
      !current.signal.aborted &&
      frontend?.owner === current.frontend.owner &&
      frontend.frontend === current.frontend.frontend
    )
      return;
    this.release(window.webContents.id);
    if (!frontend) {
      void window.loadURL("about:blank");
      return;
    }
    void this.mount(window, frontend).catch(console.warn);
  }
  private async mount(
    window: BrowserWindow,
    frontend: WindowFrontend,
    parent?: AbortSignal,
    options?: { contents: WebContents; input?: unknown; onRelease: () => void },
  ): Promise<void> {
    const contents = options?.contents ?? window.webContents;
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      frontend.signal,
      ...(parent ? [parent] : []),
    ]);
    const page: Page = {
      key: {},
      origin: createHash("sha256")
        .update(JSON.stringify([frontend.owner, frontend.frontend]))
        .digest("hex")
        .slice(0, 32),
      window,
      contents,
      input: options ? options.input : this.windowInputs.get(window),
      ...(options ? { onRelease: options.onRelease } : {}),
      frontend,
      controller,
      signal,
    };
    this.pages.set(contents.id, page);
    signal.addEventListener("abort", () => this.release(contents.id), {
      once: true,
    });
    if (parent && !options)
      signal.addEventListener(
        "abort",
        () => {
          if (!window.isDestroyed()) window.destroy();
        },
        { once: true },
      );
    const url = `yomni-application://${page.origin}/${frontend.entry}`;
    const legacyOrigin = createHash("sha256")
      .update(JSON.stringify([frontend.owner.replace(/^yomni\./, "pal."), frontend.frontend]))
      .digest("hex").slice(0, 32);
    const migration = this.ports.userData && migrateBrowserStorage({ userData: this.ports.userData,
      oldOrigin: `pal-application://${legacyOrigin}`, newOrigin: `yomni-application://${page.origin}` });
    if (migration) await migration;
    signal.throwIfAborted();
    return options ? contents.loadURL(url) : window.loadURL(url);
  }
  private async overlay(
    event: IpcMainInvokeEvent,
    raw: unknown,
  ): Promise<unknown> {
    const page = this.page(event);
    const request = z
      .discriminatedUnion("operation", [
        z
          .object({
            operation: z.literal("open"),
            input: z
              .object({
                owner: z.string().min(1),
                frontend: z.string().min(1),
                input: z.unknown().optional(),
              })
              .strict(),
          })
          .strict(),
        z
          .object({
            operation: z.literal("layout"),
            id: z.string(),
            input: z
              .object({
                x: z.number().finite(),
                y: z.number().finite(),
                width: z.number().nonnegative(),
                height: z.number().nonnegative(),
                visible: z.boolean(),
                focus: z.boolean().optional(),
              })
              .strict(),
          })
          .strict(),
        z
          .object({
            operation: z.literal("input"),
            id: z.string(),
            input: z.unknown(),
          })
          .strict(),
        z.object({ operation: z.literal("close"), id: z.string() }).strict(),
      ])
      .parse(raw);
    if (request.operation === "open") {
      if (!this.ports.frontend || !this.ports.preload)
        throw new Error("Native overlays are unavailable");
      const frontend = this.ports.frontend(
        request.input.owner,
        request.input.frontend,
      );
      const view = new WebContentsView({
        webPreferences: {
          preload: this.ports.preload,
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
        },
      });
      const contentsId = view.webContents.id;
      view.setBackgroundColor("#00000000");
      view.setVisible(false);
      const id = randomUUID();
      this.overlays.set(id, { parent: page, view });
      page.window.contentView.addChildView(view);
      const close = () => {
        this.overlays.delete(id);
        if (!page.window.isDestroyed())
          page.window.contentView.removeChildView(view);
        if (!view.webContents.isDestroyed())
          view.webContents.close({ waitForBeforeUnload: false });
        if (!page.contents.isDestroyed())
          page.contents.send("yomni.application.overlay.closed", { id });
      };
      view.webContents.once("destroyed", () => this.release(contentsId));
      try {
        await this.mount(page.window, frontend, page.signal, {
          contents: view.webContents,
          input: request.input.input,
          onRelease: close,
        });
      } catch (error) {
        this.release(contentsId);
        throw error;
      }
      return { id };
    }
    const overlay = this.overlays.get(request.id);
    if (!overlay) return;
    if (overlay.parent.key !== page.key)
      throw new Error("Open this overlay from its original window");
    const contents = overlay.view.webContents;
    if (request.operation === "close") {
      this.release(contents.id);
      return;
    }
    if (request.operation === "input") {
      const child = this.pages.get(contents.id);
      if (child) {
        child.input = request.input;
        contents.send("yomni.application.input.changed", request.input);
      }
      return;
    }
    const zoom = page.contents.getZoomFactor();
    const bounds = request.input;
    overlay.view.setBounds({
      x: Math.round(bounds.x * zoom),
      y: Math.round(bounds.y * zoom),
      width: Math.round(bounds.width * zoom),
      height: Math.round(bounds.height * zoom),
    });
    overlay.view.setVisible(bounds.visible);
    if (bounds.visible) {
      page.window.contentView.removeChildView(overlay.view);
      page.window.contentView.addChildView(overlay.view);
    }
    if (bounds.visible && bounds.focus) contents.focus();
  }
  private page(event: IpcMainInvokeEvent): Page {
    const page = this.pages.get(event.sender.id);
    if (!page) {
      this.releasedPages.get(event.sender)?.throwIfAborted();
      throw new ServiceError("UNAVAILABLE", "Application frontend unavailable");
    }
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Application frontend unavailable");
    page.signal.throwIfAborted();
    return page;
  }
  private state(window: BrowserWindow): PlatformWindowState {
    return {
      maximized: window.isMaximized(),
      fullscreen: window.isFullScreen(),
      focused: window.isFocused(),
      visible: window.isVisible(),
    };
  }
  private release(id: number): void {
    const page = this.pages.get(id);
    if (!page) return;
    this.pages.delete(id);
    this.releasedPages.set(page.contents, page.signal);
    if (page.contents === page.window.webContents)
      this.closeListeners.delete(page.window);
    page.controller.abort(
      new ServiceError("CANCELLED", "Application frontend closed"),
    );
    this.broker.revoke(page.key);
    page.onRelease?.();
  }
  dispose(): void {
    this.stopChanges();
    ipcMain.removeListener("yomni.platform.pointer", this.pointer);
    for (const id of this.pages.keys()) this.release(id);
    this.windows.clear();
    this.tray.clear();
    app.removeListener("before-quit", this.beforeQuit);
    for (const name of [
      "service.call",
      "service.open",
      "service.next",
      "service.close",
      "window",
      "delivery-response",
      "clipboard",
      "info",
      "zoom",
      "appearance",
      "dialog",
      "system-theme",
      "close-listen",
      "close-choice",
      "badge",
      "tray",
      "input",
      "overlay",
    ])
      ipcMain.removeHandler(`yomni.application.${name}`);
    protocol.unhandle("yomni-application");
    nativeTheme.removeListener("updated", this.themeChanged);
  }
}
