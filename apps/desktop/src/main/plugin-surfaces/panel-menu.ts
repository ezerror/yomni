import {
  BrowserWindow,
  ipcMain,
  screen,
  type IpcMainInvokeEvent,
} from "electron";
import { join } from "node:path";
import { z } from "zod";

const requestSchema = z
  .object({
    tabList: z
      .object({
        activeId: z.string().max(200),
        searchLabel: z.string().max(100),
        emptyLabel: z.string().max(100),
        closeLabel: z.string().max(100),
      })
      .optional(),
    variant: z.enum(["context", "dropdown"]).optional(),
    width: z.number().int().min(200).max(420).optional(),
    maxHeight: z.number().int().min(80).max(1200).optional(),
    x: z.number().finite(),
    y: z.number().finite(),
    tokens: z
      .record(z.string().regex(/^--mu-/), z.string().max(500))
      .refine((value) => Object.keys(value).length <= 256)
      .optional(),
    items: z
      .array(
        z.object({
          id: z.string().min(1).max(200),
          label: z.string().max(2048),
          disabled: z.boolean().optional(),
          separator: z.boolean().optional(),
          icon: z
            .enum(["globe", "file", "terminal", "box", "folder", "git-diff"])
            .optional(),
          image: z
            .string()
            .max(200000)
            .regex(/^(https?:\/\/|data:image\/)/i)
            .optional(),
          children: z
            .array(
              z.object({
                id: z.string().min(1).max(200),
                label: z.string().max(200),
                disabled: z.boolean().optional(),
              }),
            )
            .max(30)
            .optional(),
          controls: z
            .object({
              value: z.string().max(100),
              buttons: z
                .array(
                  z.object({
                    id: z.string().min(1).max(200),
                    label: z.string().max(100),
                    disabled: z.boolean().optional(),
                  }),
                )
                .max(4),
            })
            .optional(),
        }),
      )
      .max(10000),
  })
  .refine((request) => !!request.tabList || request.items.length <= 100, {
    message: "Ordinary menus support at most 100 items",
  });
type Request = z.infer<typeof requestSchema> & {
  submenuSide?: "left" | "right" | undefined;
};
type Entry = {
  owner?: string | undefined;
  popup: BrowserWindow;
  loaded: Promise<void>;
  id: number;
  request: Request | null;
  finish: ((value: string | null) => void) | null;
};

/** A preloaded, menu-only child window. Never changes plugin view visibility. */
export function registerPanelMenu(): void {
  const entries = new Map<BrowserWindow, Entry>();
  const trace = (phase: string, id: number) => {
    if (process.env.ELECTRON_RENDERER_URL)
      console.info(`[panel-menu] ${phase} request=${id}`);
  };
  const host = (event: IpcMainInvokeEvent) => {
    const parent = BrowserWindow.fromWebContents(event.sender);
    if (
      !parent ||
      parent.webContents !== event.sender ||
      event.senderFrame !== event.sender.mainFrame ||
      [...entries.values()].some((entry) => entry.popup === parent)
    )
      throw Error("Host renderer required");
    return parent;
  };
  const owned = (event: IpcMainInvokeEvent) => {
    const pair = [...entries].find(
      ([, entry]) => entry.popup.webContents === event.sender,
    );
    if (!pair || event.senderFrame !== event.sender.mainFrame)
      throw Error("Menu renderer required");
    return pair;
  };
  const dismiss = (entry: Entry, value: string | null = null) => {
    const finish = entry.finish;
    entry.finish = null;
    entry.request = null;
    if (!entry.popup.isDestroyed()) {
      entry.popup.hide();
      entry.popup.webContents.send("panel-menu:changed", {
        id: entry.id,
        request: null,
      });
    }
    finish?.(value);
  };
  const ensure = (parent: BrowserWindow): Entry => {
    const existing = entries.get(parent);
    if (existing) return existing;
    const popup = new BrowserWindow({
      parent,
      show: false,
      width: 256,
      height: 400,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      resizable: false,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      hasShadow: false,
      webPreferences: {
        preload: join(__dirname, "../preload/index.cjs"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    const entry: Entry = {
      popup,
      loaded: Promise.resolve(),
      id: 0,
      request: null,
      finish: null,
    };
    entries.set(parent, entry);
    popup.webContents.on("preload-error", (_event, _path, error) => {
      console.error("[panel-menu] preload failed", error);
    });
    popup.webContents.on("console-message", (event) => {
      if (event.level === "error")
        console.error("[panel-menu] renderer:", event.message);
    });
    popup.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    popup.webContents.on("will-navigate", (event) => event.preventDefault());
    const close = () => dismiss(entry);
    popup.on("blur", () => {
      if (entry.request) trace("blur", entry.id);
      close();
    });
    parent.on("move", close);
    parent.on("resize", close);
    parent.on("hide", close);
    const parentContents = parent.webContents;
    parentContents.on("did-start-loading", close);
    const dispose = () => {
      if (entries.get(parent) !== entry) return;
      entries.delete(parent);
      parent.removeListener("move", close);
      parent.removeListener("resize", close);
      parent.removeListener("hide", close);
      parent.removeListener("closed", dispose);
      parentContents.removeListener("did-start-loading", close);
      dismiss(entry);
      if (!popup.isDestroyed()) popup.destroy();
    };
    parent.once("closed", dispose);
    popup.webContents.once("render-process-gone", dispose);
    const url = process.env.ELECTRON_RENDERER_URL;
    entry.loaded = url
      ? popup.loadURL(new URL("menu.html", url).href)
      : popup.loadFile(join(__dirname, "../renderer/menu.html"));
    void entry.loaded.catch((error) => {
      console.error("[panel-menu] page failed to load", error);
      dispose();
    });
    return entry;
  };
  ipcMain.handle("panel-menu:prepare", (event) => ensure(host(event)).loaded);
  ipcMain.handle("panel-menu:dismiss", (event, raw: unknown) => {
    const entry = entries.get(host(event));
    const owner = z.string().uuid().parse(raw);
    if (entry?.owner === owner) dismiss(entry);
  });
  ipcMain.handle(
    "panel-menu:show",
    (event, input: unknown, rawOwner: unknown) => {
      const parent = host(event),
        request = requestSchema.parse(input),
        entry = ensure(parent);
      dismiss(entry);
      entry.owner = z.string().uuid().optional().parse(rawOwner);
      const id = ++entry.id;
      trace("requested", id);
      const bounds = parent.getContentBounds(),
        zoom = parent.webContents.getZoomFactor();
      const point = {
        x: Math.round(bounds.x + request.x * zoom),
        y: Math.round(bounds.y + request.y * zoom),
      };
      const area = screen.getDisplayNearestPoint(point).workArea;
      entry.request = {
        ...request,
        submenuSide: point.x - 220 * zoom >= area.x ? "left" : "right",
      };
      entry.popup.webContents.setZoomFactor(parent.webContents.getZoomFactor());
      return new Promise<string | null>((resolve) => {
        entry.finish = resolve;
        void entry.loaded
          .then(() => {
            if (entry.id === id && entry.request) {
              trace("data-sent", id);
              entry.popup.webContents.send("panel-menu:changed", {
                id,
                request: entry.request,
              });
            }
          })
          .catch(() => dismiss(entry));
      });
    },
  );
  ipcMain.handle("panel-menu:state", (event) => {
    const [, entry] = owned(event);
    return { id: entry.id, request: entry.request };
  });
  ipcMain.handle("panel-menu:fit", (event, id: unknown, height: unknown) => {
    const [parent, entry] = owned(event);
    if (id !== entry.id || !entry.request) return;
    const cssHeight = z.number().finite().positive().max(10000).parse(height);
    const zoom = parent.webContents.getZoomFactor(),
      bounds = parent.getContentBounds();
    const reserve = entry.request.items.some((item) => item.children?.length)
      ? 220
      : 0;
    const x = Math.round(
        bounds.x +
          (entry.request.x -
            (entry.request.submenuSide === "right" ? 0 : reserve)) *
            zoom,
      ),
      y = Math.round(bounds.y + entry.request.y * zoom);
    const area = screen.getDisplayNearestPoint({ x, y }).workArea;
    const width = Math.min(
        area.width,
        Math.ceil(((entry.request.width ?? 256) + reserve) * zoom),
      ),
      h = Math.min(area.height, Math.ceil(cssHeight * zoom));
    entry.popup.setBounds({
      x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
      y: Math.max(area.y, Math.min(y, area.y + area.height - h)),
      width,
      height: h,
    });
    entry.popup.show();
    trace("shown", entry.id);
  });
  ipcMain.handle("panel-menu:choose", (event, id: unknown, value: unknown) => {
    const [, entry] = owned(event);
    if (id !== entry.id || !entry.request) return;
    const action = z.string().nullable().parse(value);
    if (
      action !== null &&
      !entry.request.items.some(
        (item) =>
          !item.disabled &&
          !item.separator &&
          ((!item.children &&
            (!item.controls || entry.request?.tabList) &&
            item.id === action) ||
            item.children?.some(
              (child) => child.id === action && !child.disabled,
            )),
      )
    )
      throw Error("Invalid menu action");
    dismiss(entry, action);
  });
  ipcMain.handle("panel-menu:action", (event, id: unknown, raw: unknown) => {
    const [parent, entry] = owned(event);
    if (id !== entry.id || !entry.request) return;
    const action = z.string().parse(raw);
    if (
      !entry.request.items.some(
        (item) =>
          !item.disabled &&
          item.controls?.buttons.some(
            (button) => button.id === action && !button.disabled,
          ),
      )
    )
      throw Error("Invalid menu control");
    parent.webContents.send("panel-menu:action", {
      id: entry.id,
      owner: entry.owner,
      action,
    });
  });
  ipcMain.handle(
    "panel-menu:update",
    (event, id: unknown, rawOwner: unknown, input: unknown) => {
      const parent = host(event),
        entry = entries.get(parent);
      const owner = z.string().uuid().parse(rawOwner);
      if (!entry?.request || entry.id !== id || entry.owner !== owner) return;
      const request = requestSchema.parse(input);
      entry.request = {
        ...request,
        x: entry.request.x,
        y: entry.request.y,
        submenuSide: entry.request.submenuSide,
      };
      entry.popup.webContents.send("panel-menu:changed", {
        id: entry.id,
        request: entry.request,
      });
    },
  );
}
