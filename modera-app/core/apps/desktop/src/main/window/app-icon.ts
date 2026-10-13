import { nativeImage, nativeTheme } from "electron";
import icon from "../../../../../assets/modera-icon.json";
export function appIcon() {
  // Windows shell colors can differ from both app colors and themeSource.
  const dark =
    process.platform === "win32"
      ? nativeTheme.shouldUseDarkColorsForSystemIntegratedUI
      : nativeTheme.shouldUseDarkColors;
  return nativeImage.createFromDataURL(dark ? icon.darkData : icon.data);
}
