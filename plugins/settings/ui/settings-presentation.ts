import { useEffect, useState } from "react";
import {
  preferenceKey,
  readPreference,
} from "@yomni/ui-runtime/preference-storage";

export type SettingsPresentation = "page" | "modal";
export const SETTINGS_PRESENTATION_EVENT = "yomni.settings-presentation";

export function readSettingsPresentation(): SettingsPresentation {
  return readPreference("settingsPresentation") === "modal" ? "modal" : "page";
}

export function saveSettingsPresentation(value: SettingsPresentation): void {
  localStorage.setItem(preferenceKey("settingsPresentation"), value);
  window.dispatchEvent(new Event(SETTINGS_PRESENTATION_EVENT));
}

export function useSettingsPresentation() {
  const [presentation, setPresentation] = useState(readSettingsPresentation);
  useEffect(() => {
    const sync = () => setPresentation(readSettingsPresentation());
    window.addEventListener(SETTINGS_PRESENTATION_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(SETTINGS_PRESENTATION_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return presentation;
}
