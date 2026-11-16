import { ipcMain } from "electron";
import type { SurfaceService } from "../plugin-surfaces/surface-service";
import { commandSchema, rectangleSchema } from "./policy";
import { WebPreviewService } from "./web-preview-service";
export function registerWebPreview(
  surfaces: SurfaceService,
): WebPreviewService {
  const service = new WebPreviewService(surfaces);
  ipcMain.handle("yomni.frontend.web-capture", (event) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    return service.capture(event.sender);
  });
  ipcMain.handle("yomni.frontend.web-command", (event, input: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    return service.command(event.sender, commandSchema.parse(input));
  });
  ipcMain.handle("yomni.frontend.web-layout", (event, input: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    service.layout(event.sender, rectangleSchema.parse(input));
  });
  return service;
}
