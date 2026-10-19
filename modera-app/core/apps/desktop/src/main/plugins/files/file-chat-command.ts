import { BrowserWindow } from "electron";
import type { PluginRuntime } from "@modera/plugin-host";
import type { PluginCommandExecution } from "@modera/contracts";

/** File references are routed to the focused host window, never sent as a message. */
export function registerFileChatCommand(
  runtime: PluginRuntime,
  authorize: (
    path: string,
    execution: PluginCommandExecution,
  ) => Promise<string>,
): void {
  runtime.commands.register(
    "files",
    [
      {
        id: "files.add-to-chat",
        title: "Add file to chat",
        visibility: "public",
        readOnly: false,
        requiredPermissions: ["fs.read"],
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
          if (!window || !execution.context.projectId)
            throw new Error("Active chat window unavailable");
          window.webContents.send("composer:add-file-reference", {
            projectId: execution.context.projectId,
            sessionId: execution.context.sessionId,
            path,
          });
          return { added: true };
        },
      },
    ],
    new AbortController().signal,
    true,
  );
}
