import { ipcMain } from "electron";
import { z } from "zod";
import type { NetworkProxyService } from "../network/network-proxy-service";

const settingsSchema = z
  .object({
    mode: z.enum(["system", "direct", "custom"]),
    url: z.string().max(2048).optional(),
    bypass: z.string().max(2048).optional(),
  })
  .strict();

export function registerNetworkIpc(service: NetworkProxyService): void {
  ipcMain.handle("network:snapshot", () => service.snapshot());
  ipcMain.handle("network:save", (_event, input: unknown) =>
    service.save(settingsSchema.parse(input)),
  );
  ipcMain.handle("network:test", (_event, input: unknown) =>
    service.test(settingsSchema.parse(input)),
  );
}
