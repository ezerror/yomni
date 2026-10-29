import { BrowserWindow, ipcMain } from "electron";
import type { AppShellCall } from "../plugins/embedded/app-shell";
import { hostIpcResult } from "./host-ipc-result";

/** The window uses the same declared assistant service as installed consumers. */
export function registerAssistantIpc(call: AppShellCall): void {
  for (const operation of [
    "list",
    "create",
    "update",
    "remove",
    "open",
    "conversations",
    "tasks",
    "startTask",
    "cancelTask",
    "memoryList",
    "memorySave",
    "memoryRemove",
  ]) {
    ipcMain.handle(`assistants:${operation}`, (event, input: unknown) =>
      hostIpcResult(() => {
        if (
          !BrowserWindow.fromWebContents(event.sender) ||
          event.senderFrame !== event.sender.mainFrame
        )
          throw new Error("Host window required");
        return call("assistants", operation, input);
      }),
    );
  }
}
