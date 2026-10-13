import { contextBridge, ipcRenderer } from "electron";

function listen(
  channel: string,
  listener: (value: unknown) => void,
): () => void {
  const receive = (_event: Electron.IpcRendererEvent, value: unknown) =>
    listener(value);
  ipcRenderer.on(channel, receive);
  return () => ipcRenderer.removeListener(channel, receive);
}

contextBridge.exposeInMainWorld("moderaDesktop", {
  onData: (listener: (value: unknown) => void) =>
    listen("desktop-window:data", listener),
  onPointer: (listener: (value: unknown) => void) =>
    listen("desktop-window:pointer", listener),
  onActivity: (listener: (value: unknown) => void) =>
    listen("desktop-window:activity", listener),
  send: (value: unknown) =>
    ipcRenderer.send("desktop-window:command", "message", value),
  beginDrag: () => ipcRenderer.send("desktop-window:command", "beginDrag"),
  endDrag: () => ipcRenderer.send("desktop-window:command", "endDrag"),
  setInteractive: (value: boolean) =>
    ipcRenderer.send("desktop-window:command", "interactive", value),
  close: () => ipcRenderer.send("desktop-window:command", "close"),
});
