import { preferenceKey, readPreference } from "./preference-storage";
export type ThemeMode = "system" | "light" | "dark";
export type UiFont = "system" | "noto" | "yahei";
export type ContentFont = "ui" | "noto" | "yahei";
export type CodeFont = "system" | "consolas";

export interface ThemePreferences {
  mode: ThemeMode;
  accent: string;
  uiFont: UiFont;
  contentFont: ContentFont;
  codeFont: CodeFont;
  uiSize: number;
  contentSize: number;
  codeSize: number;
  lineHeight: number;
}

export const THEME_STORAGE_KEY = preferenceKey("theme");

export const defaultThemePreferences: ThemePreferences = {
  mode: "system",
  accent: "#3978F6",
  uiFont: "system",
  contentFont: "noto",
  codeFont: "system",
  uiSize: 14,
  contentSize: 15,
  codeSize: 12,
  lineHeight: 1.625,
};

const uiFonts: Record<UiFont, string> = {
  system:
    '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, "PingFang SC", "Noto Sans SC", "Microsoft YaHei UI", sans-serif',
  noto: '"Noto Sans CJK SC", "Noto Sans SC", "Microsoft YaHei", sans-serif',
  yahei: '"Microsoft YaHei UI", "Microsoft YaHei", sans-serif',
};

const codeFonts: Record<CodeFont, string> = {
  system:
    'ui-monospace, "SFMono-Regular", "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
  consolas: 'Consolas, "Liberation Mono", monospace',
};

function numberInRange(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

export function readThemePreferences(): ThemePreferences {
  try {
    const stored = JSON.parse(
      readPreference("theme") || "null",
    ) as Partial<ThemePreferences> | null;
    if (!stored) return defaultThemePreferences;
    return {
      mode: ["system", "light", "dark"].includes(stored.mode || "")
        ? stored.mode!
        : "system",
      accent: /^#[0-9a-f]{6}$/i.test(stored.accent || "")
        ? stored.accent!.toUpperCase()
        : defaultThemePreferences.accent,
      uiFont: ["system", "noto", "yahei"].includes(stored.uiFont || "")
        ? stored.uiFont!
        : "system",
      contentFont: ["ui", "noto", "yahei"].includes(stored.contentFont || "")
        ? stored.contentFont!
        : "noto",
      codeFont: ["system", "consolas"].includes(stored.codeFont || "")
        ? stored.codeFont!
        : "system",
      uiSize: numberInRange(stored.uiSize, 14, 12, 18),
      contentSize: numberInRange(stored.contentSize, 15, 13, 20),
      codeSize: numberInRange(stored.codeSize, 12, 10, 18),
      lineHeight: numberInRange(stored.lineHeight, 1.625, 1.4, 2),
    } as ThemePreferences;
  } catch {
    return defaultThemePreferences;
  }
}

export function applyThemePreferences(preferences: ThemePreferences): void {
  const root = document.documentElement;
  const dark =
    preferences.mode === "dark" ||
    (preferences.mode === "system" &&
      matchMedia("(prefers-color-scheme: dark)").matches);
  root.dataset.theme = dark ? "dark" : "light";
  root.style.setProperty("--mu-accent", preferences.accent);
  document.querySelectorAll<HTMLElement>(".desktop-settings-ui").forEach((scope) => scope.style.setProperty("--mu-accent", preferences.accent));
  void window.modera.app.setTheme(preferences.mode);
  root.style.setProperty("--font-ui-family", uiFonts[preferences.uiFont]);
  root.style.setProperty(
    "--font-content-family",
    preferences.contentFont === "ui"
      ? uiFonts[preferences.uiFont]
      : uiFonts[preferences.contentFont],
  );
  root.style.setProperty("--font-code-family", codeFonts[preferences.codeFont]);
  root.style.setProperty("--font-ui", `${preferences.uiSize}px`);
  root.style.setProperty("--font-body", `${preferences.contentSize}px`);
  root.style.setProperty("--font-code", `${preferences.codeSize}px`);
  root.style.setProperty("--line-body", String(preferences.lineHeight));
}

export function saveThemePreferences(preferences: ThemePreferences): void {
  localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(preferences));
  applyThemePreferences(preferences);
}

export function initializeTheme(): void {
  const apply = () => applyThemePreferences(readThemePreferences());
  apply();
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", apply);
}
