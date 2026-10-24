import { ipcMain, type IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import type { PluginService } from "../plugin-service";
export function registerProviderIpc(
  plugins: PluginService,
  uiScope: (
    input: unknown,
  ) => Promise<{ projectId: string; sessionId?: string | undefined }>,
  hostOnly: (event: IpcMainInvokeEvent) => void,
): void {
  ipcMain.handle("plugins:provider-approvals", async (event, raw: unknown) => {
    hostOnly(event);
    const scope = await uiScope(raw);
    return plugins.providerApprovals(scope.projectId);
  });
  ipcMain.handle(
    "plugins:provider-approval-revoke",
    async (event, raw: unknown) => {
      hostOnly(event);
      const value = z
        .object({
          id: z.string().uuid(),
          projectId: z.string(),
          sessionId: z.string().optional(),
        })
        .strict()
        .parse(raw);
      const scope = await uiScope({
        projectId: value.projectId,
        sessionId: value.sessionId,
      });
      await plugins.revokeProviderApproval(value.id, scope.projectId);
    },
  );
  ipcMain.handle("plugins:default-providers", async (event, raw: unknown) => {
    hostOnly(event);
    const scope = await uiScope(raw);
    return plugins.providerCatalog({
      projectId: scope.projectId,
      sessionId: scope.sessionId ?? "",
      runId: "settings",
      signal: plugins.publicCapabilities.accountSignal,
    });
  });
  ipcMain.handle(
    "plugins:default-provider-set",
    async (event, raw: unknown) => {
      hostOnly(event);
      const value = z
        .object({
          projectId: z.string(),
          sessionId: z.string().optional(),
          capability: z.string().min(1).max(120),
          version: z.number().int().positive(),
          provider: z.string().min(1).max(200).optional(),
        })
        .strict()
        .parse(raw);
      const scope = await uiScope({
        projectId: value.projectId,
        sessionId: value.sessionId,
      });
      await plugins.selectProvider(
        value.capability,
        value.version,
        value.provider,
        {
          projectId: scope.projectId,
          sessionId: scope.sessionId ?? "",
          runId: "settings",
          signal: plugins.publicCapabilities.accountSignal,
        },
      );
    },
  );
}
