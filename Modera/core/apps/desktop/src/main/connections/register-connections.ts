import { ipcMain } from "electron";
import { z } from "zod";
import type { ConnectionService } from "./connection-service";
const id = z.string().uuid();
const schema = z.object({
  id: id.optional(),
  name: z.string().trim().min(1).max(80),
  adapterId: z.string().min(1).max(80),
  executable: z.string().trim().min(1).max(4096),
  launchArgs: z
    .array(
      z
        .string()
        .max(4096)
        .refine((value) => !value.includes("\0")),
    )
    .max(32)
    .optional(),
  authentication: z.enum(["cli", "isolated-cli"]),
  enabled: z.boolean(),
  models: z.array(z.string().min(1).max(200)).max(500),
  availableModels: z.array(z.string().min(1).max(200)).max(1000).optional(),
});
export function registerConnections(service: ConnectionService) {
  ipcMain.handle("connections:discover", () => service.discover());
  ipcMain.handle(
    "connections:model-options",
    (_, value: unknown, model: unknown) =>
      service.modelOptions(
        id.parse(value),
        z.string().min(1).max(200).parse(model),
      ),
  );
  ipcMain.handle("connections:adapters", () => service.adapters());
  ipcMain.handle("connections:list", () => service.store.list());
  ipcMain.handle("connections:save", (_, input: unknown) =>
    service.save(schema.parse(input)),
  );
  ipcMain.handle("connections:inspect", (_, value: unknown) =>
    service.inspect(id.parse(value)),
  );
  ipcMain.handle("connections:login", (_, value: unknown) =>
    service.login(id.parse(value)),
  );
  ipcMain.handle("connections:logout", (_, value: unknown) =>
    service.logout(id.parse(value)),
  );
  ipcMain.handle("connections:cancel-login", (_, value: unknown) =>
    service.cancelLogin(id.parse(value)),
  );
  ipcMain.handle("connections:remove", async (_, value: unknown) => {
    const key = id.parse(value);
    await service.cancelLogin(key);
    await service.store.remove(key);
  });
}
