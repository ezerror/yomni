export type PreferenceName =
  | "theme"
  | "locale"
  | "modelSelection"
  | "settingsPresentation";

export function preferenceKey(name: PreferenceName): string {
  return `pal.${name}`;
}

export function readPreference(
  name: PreferenceName,
  storage: Storage = localStorage,
): string | null {
  return storage.getItem(preferenceKey(name));
}
