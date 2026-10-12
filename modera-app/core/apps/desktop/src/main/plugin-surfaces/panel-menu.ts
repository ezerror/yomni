import { BrowserWindow, ipcMain, Menu } from "electron";
import { z } from "zod";

const requestSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  items: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        label: z.string().max(200),
        disabled: z.boolean().optional(),
      }),
    )
    .max(100),
});

export function registerPanelMenu(): void {
  ipcMain.handle("panel-menu:show", (event, input: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (
      !window ||
      window.webContents !== event.sender ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host renderer required");
    const request = requestSchema.parse(input);
    const zoom = event.sender.getZoomFactor();
    return new Promise<string | null>((resolve) => {
      const menu = Menu.buildFromTemplate(
        request.items.map((item) => ({
          label: item.label,
          enabled: !item.disabled,
          click: () => resolve(item.id),
        })),
      );
      // OS menus sit above native plugin views without changing their visibility.
      menu.popup({
        window,
        x: Math.max(0, Math.round(request.x * zoom)),
        y: Math.max(0, Math.round(request.y * zoom)),
        callback: () => resolve(null),
      });
    });
  });
}
