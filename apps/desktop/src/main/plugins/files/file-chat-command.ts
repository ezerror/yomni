import { BrowserWindow } from "electron";
import type { PluginRuntime } from "@anypal/plugin-host";
import type { PluginCommandExecution } from "@anypal/contracts";

/** Import through the host attachment store, then stage the file in the focused composer. */
export function registerFileChatCommand(
  runtime: PluginRuntime,
  authorize: (
    path: string,
    execution: PluginCommandExecution,
  ) => Promise<string>,
  importFile?: (
    path: string,
  ) => Promise<import("@anypal/contracts").Attachment>,
): void {
  runtime.commands.register(
    "pal.files",
    [
      {
        id: "pal.files.add-to-chat",
        title: "Add file to chat",
        visibility: "public",
        readOnly: false,
        requiredPermissions: ["pal.fs.read"],
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["path"],
          properties: {
            path: { type: "string", minLength: 1, maxLength: 4096 },
          },
        },
        async run(input, execution) {
          const path = await authorize(
            (input as { path: string }).path,
            execution,
          );
          execution.context.signal.throwIfAborted();
          const window = BrowserWindow.getFocusedWindow();
          if (!window) throw new Error("Active chat window unavailable");
          if (!importFile)
            throw new Error("Chat attachment service unavailable");
          const attachment = await importFile(path);
          execution.context.signal.throwIfAborted();
          window.webContents.send("composer:add-file-attachment", {
            ...(execution.context.projectId &&
            execution.context.projectId !== "independent"
              ? { projectId: execution.context.projectId }
              : {}),
            sessionId: execution.context.sessionId,
            sourcePath: path,
            attachment,
          });
          return { added: true };
        },
      },
    ],
    new AbortController().signal,
    true,
  );
}
