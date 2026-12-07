import { unwrapHostResult, type HostResult } from "@yomni/contracts";
import { ipcRenderer } from "electron";
import type { PluginUiHostApi, PluginUiView } from "@yomni/contracts";
import {
  unwrapToolSlotReply,
  type ToolSlotReply,
} from "../shared/tool-slot-transport";
import { unwrapHostPanelReply } from "../shared/host-panel-transport";

/** The same native presentation adapter serves application and existing host frontends. */
export function createPluginUiHostApi(): PluginUiHostApi {
  return {
    terminalSignal: (token, input) =>
      ipcRenderer.send("plugins:host-panel-terminal-signal", token, input),
    browserAnnotationAction: (input) =>
      ipcRenderer.invoke("web-preview:annotation-action", input),
    onFileAttachment(listener) {
      const receive = (
        _event: Electron.IpcRendererEvent,
        value: Parameters<typeof listener>[0],
      ) => listener(value);
      ipcRenderer.on("composer:add-file-attachment", receive);
      return () =>
        ipcRenderer.removeListener("composer:add-file-attachment", receive);
    },
    slotCall: (input) =>
      ipcRenderer.invoke("plugins:slot-call", input).then(unwrapHostResult),
    toolSlotOpen: (input) =>
      ipcRenderer
        .invoke("plugins:tool-slot-open", input)
        .then(unwrapHostResult<{ token: string }>),
    workspaceSlotCall: (input) =>
      ipcRenderer
        .invoke("plugins:workspace-slot-call", input)
        .then(unwrapHostResult),
    toolSlotCall: (token, input) =>
      ipcRenderer
        .invoke("plugins:tool-slot-call", token, input)
        .then(unwrapHostResult<ToolSlotReply>)
        .then(unwrapToolSlotReply),
    hostPanelOpen: (request) =>
      ipcRenderer.invoke("plugins:host-panel-open", request),
    hostPanelCall: (token, operation, input) =>
      ipcRenderer
        .invoke("plugins:host-panel-call", {
          token,
          operation,
          input,
        })
        .then(unwrapHostPanelReply)
        .then((value) =>
          operation.startsWith("services.") || operation === "slots"
            ? unwrapHostResult(value as HostResult<unknown>)
            : value,
        ),
    onHostPanelWeb: (listener) => {
      const receive = (
        _event: Electron.IpcRendererEvent,
        value: Parameters<typeof listener>[0],
      ) => listener(value);
      ipcRenderer.on("plugins:host-panel-web", receive);
      return () => {
        ipcRenderer.removeListener("plugins:host-panel-web", receive);
      };
    },
    onHostPanelTerminal: (listener) => {
      const receive = (
        _event: Electron.IpcRendererEvent,
        value: Parameters<typeof listener>[0],
      ) => listener(value);
      ipcRenderer.on("plugins:host-panel-terminal", receive);
      return () =>
        ipcRenderer.removeListener("plugins:host-panel-terminal", receive);
    },
    hostRenderer: (input) => ipcRenderer.invoke("plugins:host-renderer", input),
    uiCommand: (request, id, input) =>
      ipcRenderer.invoke("yomni.ui.command.execute", { request, id, input }),
    uiRequest: (request) =>
      ipcRenderer
        .invoke("plugins:ui-request", request)
        .then(unwrapHostResult<PluginUiView>),
    uiUnmount: (request) => ipcRenderer.invoke("plugins:ui-unmount", request),
  };
}
