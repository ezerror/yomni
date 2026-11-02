/** Appearance is application policy supplied by a frontend owner, independent of native window chrome. */
export const APPLICATION_APPEARANCE_CONTRACT = {
  contract: "pal.app-shell.appearance",
  apiVersion: 1,
  transport: "clone",
} as const;
export const APPLICATION_APPEARANCE_READ = "pal.app-shell.appearance.read";
export const APPLICATION_APPEARANCE_WRITE = "pal.app-shell.appearance.write";
export type ApplicationThemeMode = "system" | "light" | "dark";
export interface ApplicationAppearanceSnapshot {
  readonly revision: number;
  readonly mode: ApplicationThemeMode;
}
