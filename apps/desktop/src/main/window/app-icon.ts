import { app, nativeImage, nativeTheme, type BrowserWindow } from "electron";
import { join } from "node:path";
import branding from "../../../config/branding.json";
import icon from "../../../assets/yomni-icon.json";
export function appIcon() {
  // Windows shell colors can differ from both app colors and themeSource.
  const dark =
    process.platform === "win32"
      ? nativeTheme.shouldUseDarkColorsForSystemIntegratedUI
      : nativeTheme.shouldUseDarkColors;
  return nativeImage.createFromDataURL(dark ? icon.darkData : icon.data);
}

export function configureAppTaskbarIcon(
  window: Pick<BrowserWindow, "setAppDetails">,
): void {
  if (process.platform !== "win32") return;
  // The taskbar group can fall back to electron.exe even with a window icon.
  // Give the shell an explicit window identity and a persistent icon resource.
  window.setAppDetails({
    appId: branding.appId,
    appIconPath: app.isPackaged
      ? join(process.resourcesPath, "yomni.ico")
      : join(app.getAppPath(), "assets", "yomni.ico"),
    appIconIndex: 0,
  });
}
