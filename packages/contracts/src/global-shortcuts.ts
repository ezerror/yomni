export const GLOBAL_SHORTCUTS_CONTRACT = {
  contract: "yomni.platform.global-shortcuts",
  apiVersion: 1,
  transport: "reference",
} as const;

export const GLOBAL_SHORTCUT_PERMISSION =
  "yomni.platform.global-shortcuts.register";

export interface GlobalShortcutRegistration {
  /** An Electron accelerator, such as CommandOrControl+Shift+8. */
  readonly accelerator: string;
  onPressed(signal: AbortSignal): void | Promise<void>;
}

export interface GlobalShortcutLease {
  readonly signal: AbortSignal;
  release(): void;
}
