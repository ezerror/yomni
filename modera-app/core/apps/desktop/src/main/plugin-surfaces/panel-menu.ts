import {
  BrowserWindow,
  ipcMain,
  WebContentsView,
  type IpcMainInvokeEvent,
} from "electron";
import { join } from "node:path";
import { z } from "zod";
import { placeNativeView } from "./native-view-layers";

const requestSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    label: z.string().max(200),
    variant: z.enum(["context", "dropdown"]),
    items: z
      .array(
        z
          .object({
            id: z.string().max(200),
            label: z.string().max(200),
            disabled: z.boolean().optional(),
            image: z.string().max(1_000_000).optional(),
            icon: z
              .enum([
                "close",
                "bottom",
                "right",
                "columns",
                "rows",
                "file",
                "globe",
                "terminal",
                "box",
              ])
              .optional(),
          })
          .strict(),
      )
      .max(100),
    tokens: z
      .record(z.string().regex(/^--mu-/), z.string().max(500))
      .refine((value) => Object.keys(value).length <= 256),
  })
  .strict();

/** Render the shared menu above all native plugin views without hiding their content. */
export function registerPanelMenu(): void {
  const entries = new Map<
    number,
    {
      parent: BrowserWindow;
      view: WebContentsView;
      request: z.infer<typeof requestSchema>;
      finish(value: string | null): void;
    }
  >();
  const active = new Map<BrowserWindow, () => void>();
  const owned = (event: IpcMainInvokeEvent) => {
    const entry = entries.get(event.sender.id);
    if (!entry || event.senderFrame !== event.sender.mainFrame)
      throw Error("Panel menu required");
    return entry;
  };
  ipcMain.handle("panel-menu:show", (event, input: unknown) => {
    const parent = BrowserWindow.fromWebContents(event.sender);
    if (
      !parent ||
      parent.webContents !== event.sender ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw Error("Host renderer required");
    const request = requestSchema.parse(input);
    active.get(parent)?.();
    return new Promise<string | null>((resolve) => {
      const focused = parent.contentView.children.find(
        (child) =>
          child instanceof WebContentsView && child.webContents.isFocused(),
      ) as WebContentsView | undefined;
      const view = new WebContentsView({
        webPreferences: {
          preload: join(__dirname, "../preload/index.cjs"),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          backgroundThrottling: false,
        },
      });
      view.setBackgroundColor("#00000000");
      // Keep the transparent renderer active so its viewport can settle before
      // measuring. The menu itself stays hidden until its position is ready.
      let closed = false;
      const finish = (value: string | null) => {
        if (closed) return;
        closed = true;
        entries.delete(view.webContents.id);
        active.delete(parent);
        parent.removeListener("blur", dismiss);
        parent.removeListener("resize", dismiss);
        parent.removeListener("closed", dismiss);
        if (!parent.isDestroyed()) {
          parent.contentView.removeChildView(view);
          if (parent.isFocused()) {
            const target = focused?.webContents;
            if (target && !target.isDestroyed()) target.focus();
            else parent.webContents.focus();
          }
        }
        resolve(value);
        // Let the selection IPC finish before destroying its sender.
        setImmediate(() => {
          if (!view.webContents.isDestroyed()) view.webContents.close();
        });
      };
      const dismiss = () => finish(null);
      active.set(parent, dismiss);
      entries.set(view.webContents.id, { parent, view, request, finish });
      parent.once("closed", dismiss);
      parent.on("blur", dismiss);
      parent.on("resize", dismiss);
      view.webContents.once("render-process-gone", dismiss);
      placeNativeView(parent, view, "menu");
      const [width = 0, height = 0] = parent.getContentSize();
      view.setBounds({ x: 0, y: 0, width, height });
      view.webContents.setZoomFactor(parent.webContents.getZoomFactor());
      view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      view.webContents.on("will-navigate", (event) => event.preventDefault());
      const url = process.env.ELECTRON_RENDERER_URL;
      const loaded = url
        ? view.webContents.loadURL(`${url.split("#")[0]}#panel-menu-overlay`)
        : view.webContents.loadFile(join(__dirname, "../renderer/index.html"), {
            hash: "panel-menu-overlay",
          });
      void loaded.catch(dismiss);
    });
  });
  ipcMain.handle("panel-menu:state", (event) => owned(event).request);
  ipcMain.handle("panel-menu:ready", (event) => {
    const { parent, view } = owned(event);
    placeNativeView(parent, view, "menu");
    const [width, height] = parent.getContentSize();
    view.setBounds({ x: 0, y: 0, width, height });
    view.setVisible(true);
    view.webContents.focus();
  });
  ipcMain.handle("panel-menu:choose", (event, value: unknown) => {
    const entry = owned(event);
    const id = z.string().nullable().parse(value);
    if (
      id !== null &&
      !entry.request.items.some((item) => item.id === id && !item.disabled)
    )
      throw Error("Invalid menu action");
    entry.finish(id);
  });
}
