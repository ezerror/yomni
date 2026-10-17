import { ipcMain, type IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import type { PluginService } from "../plugin-service";

/** Native UI entry points share the command handler and account-local preferences. */
export function registerFileNavigationIpc(
  plugins: PluginService,
  uiScope: (
    input: unknown,
  ) => Promise<{ projectId: string; sessionId?: string | undefined }>,
  hostOnly: (event: IpcMainInvokeEvent) => void,
): void {
  ipcMain.handle("plugins:host-command", async (event, raw: unknown) => {
    hostOnly(event);
    const value = z
      .object({
        id: z.literal("files.open"),
        input: z.object({ path: z.string().min(1).max(4096) }).strict(),
        projectId: z.string(),
        sessionId: z.string(),
      })
      .strict()
      .parse(raw);
    const scope = await uiScope({
      projectId: value.projectId,
      ...(value.sessionId ? { sessionId: value.sessionId } : {}),
    });
    const workspacePath = await plugins.configurationDirectory(
      scope.projectId,
      value.sessionId,
    );
    const controller = new AbortController();
    const closed = () => controller.abort(new Error("Source window closed"));
    event.sender.once("destroyed", closed);
    const context = {
      projectId: scope.projectId,
      sessionId: value.sessionId,
      runId: "user-interface",
      ...(workspacePath ? { workspacePath } : {}),
      signal: AbortSignal.any([
        plugins.publicCapabilities.accountSignal,
        controller.signal,
      ]),
    };
    try {
      return await plugins.executeHostCommand(value.id, value.input, context);
    } finally {
      event.sender.removeListener("destroyed", closed);
    }
  });
  ipcMain.handle("plugins:default-providers", async (event, raw: unknown) => {
    hostOnly(event);
    const scope = await uiScope(raw);
    return [
      plugins.fileNavigation.snapshot({
        projectId: scope.projectId,
        sessionId: scope.sessionId ?? "",
        runId: "settings",
        signal: plugins.publicCapabilities.accountSignal,
      }),
    ];
  });
  ipcMain.handle(
    "plugins:default-provider-set",
    async (event, raw: unknown) => {
      hostOnly(event);
      const value = z
        .object({
          projectId: z.string(),
          sessionId: z.string().optional(),
          capability: z.literal("files.open"),
          provider: z.string().min(1).max(200).optional(),
        })
        .strict()
        .parse(raw);
      const scope = await uiScope({
        projectId: value.projectId,
        sessionId: value.sessionId,
      });
      await plugins.fileNavigation.select(value.provider, {
        projectId: scope.projectId,
        sessionId: scope.sessionId ?? "",
        runId: "settings",
        signal: plugins.publicCapabilities.accountSignal,
      });
    },
  );
}
