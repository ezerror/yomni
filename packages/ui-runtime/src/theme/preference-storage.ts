export type PreferenceName =
  | "theme"
  | "locale"
  | "modelSelection"
  | "inputPreferences"
  | "settingsPresentation";

export function preferenceKey(name: PreferenceName): string {
  return `yomni.${name}`;
}

export function readPreference(
  name: PreferenceName,
  storage: Storage = localStorage,
): string | null {
  return storage.getItem(preferenceKey(name));
}
