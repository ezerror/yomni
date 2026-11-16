import { ipcRenderer } from "electron";

window.addEventListener(
  "pointerdown",
  () => ipcRenderer.send("yomni.platform.pointer"),
  true,
);
