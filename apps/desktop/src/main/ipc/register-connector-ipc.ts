import { ipcMain } from "electron";
import { z } from "zod";
import type { ConnectorService } from "../connectors/connector-service";

const id = z.string().min(1).max(200);
const scope = z
  .object({
    projectId: z.string().min(1).max(80).nullable(),
    sessionId: z.string().uuid().optional(),
  })
  .strict();
const target = z.object({ id, scope: scope.optional() }).strict();
const values = z.record(z.string().min(1).max(64), z.string().max(16000));

export function registerConnectorIpc(connectors: ConnectorService) {
  ipcMain.handle("connectors:catalog", (_event, input: unknown) =>
    connectors.catalog(scope.optional().parse(input)),
  );
  ipcMain.handle("connectors:list", (_event, input: unknown) =>
    connectors.list(scope.optional().parse(input)),
  );
  ipcMain.handle("connectors:create", (_event, input: unknown) =>
    connectors.create(
      z
        .object({
          definitionId: id,
          name: z.string().trim().min(1).max(200),
          values: values.optional(),
        })
        .strict()
        .parse(input),
    ),
  );
  ipcMain.handle("connectors:update", (_event, input: unknown) =>
    connectors.update(
      z
        .object({
          id,
          name: z.string().trim().min(1).max(200),
          values: z
            .record(z.string().min(1).max(64), z.string().max(16000).nullable())
            .optional(),
        })
        .strict()
        .parse(input),
    ),
  );
  for (const action of ["connect", "disconnect", "login"] as const)
    ipcMain.handle(`connectors:${action}`, (_event, input: unknown) => {
      const value = target.parse(input);
      return connectors[action](value.id, value.scope);
    });
  for (const action of ["cancelLogin", "logout", "remove"] as const)
    ipcMain.handle(`connectors:${action}`, (_event, input: unknown) =>
      connectors[action](id.parse(input)),
    );
  ipcMain.handle("connectors:set-enabled", (_event, input: unknown) => {
    const value = target
      .extend({ enabled: z.boolean().nullable() })
      .parse(input);
    return connectors.setEnabled(value.id, value.enabled, value.scope);
  });
}
