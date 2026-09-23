import { BrowserWindow, ipcMain } from "electron";
import { z } from "zod";
import type { VendorLoginEvent } from "@modera/contracts";
import { AccountService } from "./account-service";

const id = z.string().uuid();
export function registerAccountIpc(service: AccountService): void {
  ipcMain.handle("vendor-accounts:list", () => service.list());
  ipcMain.handle("vendor-accounts:start", (_event, vendorId: unknown) =>
    service.start(z.string().min(1).max(80).parse(vendorId)),
  );
  ipcMain.handle("vendor-accounts:respond", (_event, raw: unknown) => {
    const input = z
      .object({ loginId: id, promptId: id, value: z.string().max(10000) })
      .strict()
      .parse(raw);
    service.respond(input.loginId, input.promptId, input.value);
  });
  ipcMain.handle("vendor-accounts:cancel", (_event, loginId: unknown) =>
    service.cancel(id.parse(loginId)),
  );
  ipcMain.handle("vendor-accounts:remove", (_event, accountId: unknown) =>
    service.remove(id.parse(accountId)),
  );
  ipcMain.handle("vendor-accounts:refresh", (_event, accountId: unknown) =>
    service.refresh(id.parse(accountId)),
  );
  ipcMain.handle("vendor-accounts:set-models", (_event, raw: unknown) => {
    const input = z
      .object({
        accountId: id,
        modelIds: z.array(z.string().min(1).max(200)).max(500),
      })
      .strict()
      .parse(raw);
    return service.setModels(input.accountId, input.modelIds);
  });
  ipcMain.handle("vendor-accounts:set-enabled", (_event, raw: unknown) => {
    const input = z
      .object({ accountId: id, enabled: z.boolean() })
      .strict()
      .parse(raw);
    return service.setEnabled(input.accountId, input.enabled);
  });
}
export function emitAccountEvent(event: VendorLoginEvent): void {
  for (const window of BrowserWindow.getAllWindows())
    if (!window.isDestroyed())
      window.webContents.send("vendor-accounts:event", event);
}
