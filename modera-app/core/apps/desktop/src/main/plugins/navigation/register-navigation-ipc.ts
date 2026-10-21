import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import type { PluginService } from "../plugin-service";
import { recordNavigationFailure } from "./navigation-diagnostics";

/** Native UI entry points share the command handler and account-local preferences. */
export function registerNavigationIpc(
  plugins: PluginService,
  uiScope: (
    input: unknown,
  ) => Promise<{ projectId: string; sessionId?: string | undefined }>,
  hostOnly: (event: IpcMainInvokeEvent) => void,
): void {
  ipcMain.handle("plugins:host-command", async (event, raw: unknown) => {
    hostOnly(event);
    const scopeFields = {
      projectId: z.string(),
      sessionId: z.string(),
      locale: z.string().max(80).optional(),
    };
    const value = z
      .discriminatedUnion("id", [
        z
          .object({
            ...scopeFields,
            id: z.literal("pal.files.open"),
            input: z
              .object({
                path: z.string().min(1).max(4096),
                line: z.number().int().positive().max(2147483647).optional(),
                column: z.number().int().positive().max(2147483647).optional(),
                endLine: z.number().int().positive().max(2147483647).optional(),
                endColumn: z
                  .number()
                  .int()
                  .positive()
                  .max(2147483647)
                  .optional(),
              })
              .strict(),
          })
          .strict(),
        z
          .object({
            ...scopeFields,
            id: z.literal("pal.host.browser.open"),
            input: z.object({ url: z.string().min(1).max(4000) }).strict(),
          })
          .strict(),
      ])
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
      const result = await plugins.executeHostCommand(
        value.id,
        value.input,
        context,
        value.locale,
      );
      return result;
    } catch (error) {
      if (!context.signal.aborted)
        await recordNavigationFailure(value.id, error);
      if (value.id !== "pal.host.browser.open") throw error;
      if (!context.signal.aborted)
        await plugins.publicCapabilities.call(
          {
            id: "host.navigation",
            owner: "pal.host",
            label: "Browser",
            projectId: scope.projectId,
            signal: context.signal,
            taskSignal: context.signal,
            context,
            request: {
              id: "host.navigation",
              sessionId: value.sessionId,
              locale: value.locale ?? "en",
            },
            window: BrowserWindow.fromWebContents(event.sender) ?? undefined,
            visible: () => !event.sender.isDestroyed(),
            admits: (id) => id === "pal.toast",
          },
          "toast.show",
          {
            level: "error",
            text: value.locale?.startsWith("zh")
              ? "无法打开网页，请检查默认浏览器提供者是否可用。"
              : "Could not open page. Check the default browser provider.",
          },
        );
      return { opened: false };
    } finally {
      event.sender.removeListener("destroyed", closed);
    }
  });
}
