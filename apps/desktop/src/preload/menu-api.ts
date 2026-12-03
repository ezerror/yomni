import { ipcRenderer } from "electron";
import type { NativeMenuApi } from "@yomni/contracts/native-menu";
export function createNativeMenuApi(): NativeMenuApi {
  return {
    action: (id, action) => ipcRenderer.invoke("panel-menu:action", id, action),
    update: (id, owner, request) =>
      ipcRenderer.invoke("panel-menu:update", id, owner, request),
    onAction: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: Parameters<typeof listener>[0],
      ) => listener(value);
      ipcRenderer.on("panel-menu:action", handler);
      return () => ipcRenderer.removeListener("panel-menu:action", handler);
    },
    prepare: (frontend, loading) =>
      ipcRenderer.invoke("panel-menu:prepare", frontend, loading),
    state: () => ipcRenderer.invoke("panel-menu:state"),
    onChanged: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        state: Parameters<typeof listener>[0],
      ) => listener(state);
      ipcRenderer.on("panel-menu:changed", handler);
      return () => ipcRenderer.removeListener("panel-menu:changed", handler);
    },
    fit: (id, height) => ipcRenderer.invoke("panel-menu:fit", id, height),
    choose: (id, action) => ipcRenderer.invoke("panel-menu:choose", id, action),
    show: (request, owner) =>
      ipcRenderer.invoke("panel-menu:show", request, owner),
    dismiss: (owner) => ipcRenderer.invoke("panel-menu:dismiss", owner),
  };
}
