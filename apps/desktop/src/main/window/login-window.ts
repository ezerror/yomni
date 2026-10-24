import { BrowserWindow, screen } from "electron";
import { join } from "node:path";
import { is } from "@electron-toolkit/utils";
import { appIcon } from "./app-icon";

export function createLoginWindow(
  workspace?: BrowserWindow,
  setupRequired = false,
): BrowserWindow {
  const display = workspace
    ? screen.getDisplayMatching(workspace.getNormalBounds())
    : screen.getPrimaryDisplay();
  const area = display.workArea;
  const width = Math.min(setupRequired ? 420 : 680, area.width);
  const height = Math.min(setupRequired ? 620 : 440, area.height);
  const window = new BrowserWindow({
    width,
    height,
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    roundedCorners: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    show: false,
    icon: appIcon(),
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  if (is.dev && process.env.ELECTRON_RENDERER_URL) {
    const url = new URL(process.env.ELECTRON_RENDERER_URL);
    url.hash = "account";
    void window.loadURL(url.href);
  } else {
    void window.loadFile(join(__dirname, "../renderer/index.html"), {
      hash: "account",
    });
  }
  return window;
}
