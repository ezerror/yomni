import { BrowserWindow, ipcMain } from "electron";
import { ASSISTANT_MEMORY_READ_OPERATIONS } from "@anypal/contracts";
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
    "memoryRequest",
  ]) {
    ipcMain.handle(`assistants:${operation}`, (event, input: unknown) =>
      hostIpcResult(() => {
        if (
          !BrowserWindow.fromWebContents(event.sender) ||
          event.senderFrame !== event.sender.mainFrame
        )
          throw new Error("Host window required");
        const method =
          operation === "memoryRequest"
            ? (ASSISTANT_MEMORY_READ_OPERATIONS as readonly unknown[]).includes(
                (input as { operation?: unknown } | undefined)?.operation,
              )
              ? "memoryInspect"
              : "memoryManage"
            : operation;
        return call("assistants", method, input);
      }),
    );
  }
}
