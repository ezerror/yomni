import { nativeImage } from "electron";
import icon from "../../../../../assets/modera-icon.json";
export function appIcon() {
  return nativeImage.createFromDataURL(icon.data);
}
