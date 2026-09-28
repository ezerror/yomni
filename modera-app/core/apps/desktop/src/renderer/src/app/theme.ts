import { preferenceKey, readPreference } from "./preference-storage";
import { appearancePresets, appearanceVariables, resolveAppearance, resolveTypography, type Appearance } from "@modera/ui";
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
  appearance: Appearance;
}

export const THEME_STORAGE_KEY = preferenceKey("theme");
export const THEME_CHANGE_EVENT = "modera:theme-change";

/** Resolve the same appearance tokens sent to isolated plugin views, without probing the DOM. */
export function pluginThemeSnapshot(preferences = readThemePreferences()): import("@modera/contracts").PluginSurfaceTheme {
  const mode = preferences.mode === "system"
    ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
    : preferences.mode;
  const variables = appearanceVariables(preferences.appearance) as Record<string, string>;
  const resolve = (value: string): string => {
    if (!value.startsWith("light-dark(")) return value;
    const content = value.slice(11, -1);
    let depth = 0;
    for (let index = 0; index < content.length; index++) {
      if (content[index] === "(") depth++;
      else if (content[index] === ")") depth--;
      else if (content[index] === "," && depth === 0)
        return (mode === "dark" ? content.slice(index + 1) : content.slice(0, index)).trim();
    }
    return value;
  };
  const color = (name: string) => resolve(variables[`--mu-${name}`] ?? "");
  return { mode, accent: preferences.accent, colors: {
    page: color("page"), card: color("card"), control: color("control"),
    ink: color("ink"), muted: mode === "dark" ? "#9297a0" : "#777d87",
    line: color("line"), soft: color("soft"),
  } };
}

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
  appearance: { ...appearancePresets.modera },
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
      appearance: resolveAppearance({ ...(stored.appearance && typeof stored.appearance === "object" ? stored.appearance : {}), typography: stored.appearance?.typography ?? resolveTypography(stored) }),
    } as ThemePreferences;
  } catch {
    return defaultThemePreferences;
  }
}

export function applyThemePreferences(preferences: ThemePreferences): void {
  const root = document.documentElement;
  const typography = preferences.appearance.typography;
  const dark =
    preferences.mode === "dark" ||
    (preferences.mode === "system" &&
      matchMedia("(prefers-color-scheme: dark)").matches);
  root.dataset.theme = dark ? "dark" : "light";
  root.dataset.layout = preferences.appearance.layout;
  root.dataset.executionStyle = preferences.appearance.execution;
  for (const key of ["--mu-page", "--mu-card", "--mu-control", "--mu-ink", "--mu-line", "--app-bg", "--surface", "--text", "--border", "--border-strong"]) root.style.removeProperty(key);
  const palette = preferences.appearance.colors;
  for (const [key, value] of Object.entries({ "--app-bg": palette.background, "--surface": palette.surface, "--text": palette.text, "--border": palette.border, "--border-strong": palette.border })) if (value) root.style.setProperty(key, value);
  for (const [key, value] of Object.entries(appearanceVariables(preferences.appearance))) root.style.setProperty(key, String(value));
  root.style.setProperty("--mu-accent", preferences.accent);
  document.querySelectorAll<HTMLElement>(".desktop-settings-ui").forEach((scope) => scope.style.setProperty("--mu-accent", preferences.accent));
  void window.modera.app.setTheme(preferences.mode);
  root.style.setProperty("--font-ui-family", uiFonts[typography.uiFont]);
  root.style.setProperty(
    "--font-content-family",
    typography.contentFont === "ui"
      ? uiFonts[typography.uiFont]
      : uiFonts[typography.contentFont],
  );
  root.style.setProperty("--font-code-family", codeFonts[typography.codeFont]);
  root.style.setProperty("--font-ui", `${typography.uiSize}px`);
  root.style.setProperty("--font-body", `${typography.contentSize}px`);
  root.style.setProperty("--font-code", `${typography.codeSize}px`);
  root.style.setProperty("--line-body", String(typography.lineHeight));
}

export function saveThemePreferences(preferences: ThemePreferences): void {
  localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(preferences));
  applyThemePreferences(preferences);
  window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
}

export function initializeTheme(): void {
  const apply = () => applyThemePreferences(readThemePreferences());
  apply();
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    apply();
    window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
  });
}
