import { ipcMain } from "electron";
import { z } from "zod";
import type { TerminalService } from "./terminal-service";

const id = z.string().uuid();
const dimensions = z
  .object({
    cols: z.number().int().min(2).max(500),
    rows: z.number().int().min(1).max(300),
  })
  .strict();
const top = (event: Electron.IpcMainInvokeEvent) => {
  if (event.senderFrame !== event.sender.mainFrame)
    throw new Error("Top frame required");
  return event.sender;
};
export function registerTerminal(service: TerminalService): void {
  ipcMain.handle("pal.frontend.terminal-attach", (event) =>
    service.attach(top(event)),
  );
  ipcMain.handle("pal.frontend.terminal-create", (event, value) => {
    const size = dimensions.parse(value);
    return service.create(top(event), size.cols, size.rows);
  });
  ipcMain.handle("pal.frontend.terminal-write", (event, value) => {
    const input = z
      .object({ id, data: z.string().max(65536) })
      .strict()
      .parse(value);
    service.write(top(event), input.id, input.data);
  });
  ipcMain.handle("pal.frontend.terminal-resize", (event, value) => {
    const input = dimensions.extend({ id }).strict().parse(value);
    service.resize(top(event), input.id, input.cols, input.rows);
  });
  ipcMain.handle("pal.frontend.terminal-close", (event, value) => {
    const input = z.object({ id }).strict().parse(value);
    service.close(top(event), input.id);
  });
}
