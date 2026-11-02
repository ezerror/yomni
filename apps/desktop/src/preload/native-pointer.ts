import { ipcRenderer } from "electron";

window.addEventListener(
  "pointerdown",
  () => ipcRenderer.send("pal.platform.pointer"),
  true,
);
