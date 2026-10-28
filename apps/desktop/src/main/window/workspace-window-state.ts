import { profilePathsFromElectron } from "../infrastructure/profile-paths";
import { app, screen, type BrowserWindow, type Rectangle } from "electron";
import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

type WindowState = { bounds: Rectangle; maximized: boolean };
const path = () => {
  const file = join(
    profilePathsFromElectron(app.getPath("userData")).state,
    "workspace-window.json",
  );
  mkdirSync(dirname(file), { recursive: true });
  return file;
};
export function restoredWindow(): WindowState | undefined {
  try {
    const value = JSON.parse(readFileSync(path(), "utf8")) as WindowState;
    const bounds = value.bounds;
    if (
      !bounds ||
      ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)
    )
      return;
    const area = screen.getDisplayMatching(bounds).workArea;
    const width = Math.min(area.width, Math.max(560, bounds.width));
    const height = Math.min(area.height, Math.max(600, bounds.height));
    return {
      maximized: value.maximized === true,
      bounds: {
        width,
        height,
        x: Math.max(area.x, Math.min(area.x + area.width - width, bounds.x)),
        y: Math.max(area.y, Math.min(area.y + area.height - height, bounds.y)),
      },
    };
  } catch {
    return;
  }
}
export function trackWorkspaceWindow(window: BrowserWindow) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = () => {
    clearTimeout(timer);
    if (window.isDestroyed() || window.isMinimized() || window.isFullScreen())
      return;
    try {
      const file = path();
      writeFileSync(
        file + ".tmp",
        JSON.stringify({
          bounds: window.getNormalBounds(),
          maximized: window.isMaximized(),
        }),
      );
      renameSync(file + ".tmp", file);
    } catch (error) {
      console.warn("Workspace window state could not be saved", error);
    }
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(save, 250);
  };
  window.on("resize", schedule);
  window.on("move", schedule);
  window.on("maximize", schedule);
  window.on("unmaximize", schedule);
  window.on("close", save);
  window.once("closed", () => clearTimeout(timer));
}
