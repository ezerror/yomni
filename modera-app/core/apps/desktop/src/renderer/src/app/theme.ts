import { readPluginCatalog } from "./plugin-catalog";
import { preferenceKey, readPreference } from "./preference-storage";
import { codexThemeSeed, codexThemeColors } from "./codex-themes";
import {
  appearancePresets,
  appearancePresetAccents,
  appearanceVariables,
  resolveAppearance,
  resolveTypography,
  type Appearance,
  type AppearancePreset,
} from "@modera/ui";
export type ThemeMode = "system" | "light" | "dark";
export type UiFont = "system" | "noto" | "yahei";
export type ContentFont = "ui" | "noto" | "yahei";
export type CodeFont = "system" | "consolas";

export interface ThemePreferences {
  themePluginId?: string | undefined;
  lightThemeId: string;
  darkThemeId: string;
  lightAppearance?: Appearance | undefined;
  darkAppearance?: Appearance | undefined;
  lightAccent?: string | undefined;
  darkAccent?: string | undefined;
  lightRadiusOverride?: number | undefined;
  darkRadiusOverride?: number | undefined;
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
export const THEME_PACK_CHANGE_EVENT = "modera:theme-pack-change";
export const builtinThemeIds: readonly AppearancePreset[] = [
  "modera",
  "warm-ink",
];
export function resolvedThemeMode(mode: ThemeMode): "light" | "dark" {
  return mode === "system"
    ? matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light"
    : mode;
}
export function selectedThemeId(
  preferences: ThemePreferences,
  mode = resolvedThemeMode(preferences.mode),
): string {
  return mode === "dark" ? preferences.darkThemeId : preferences.lightThemeId;
}
export function themePluginIdFor(
  preferences: ThemePreferences,
): string | undefined {
  const id = selectedThemeId(preferences);
  return id.startsWith("plugin:") ? id.slice(7) : undefined;
}
export function themeAppearance(
  preferences: ThemePreferences,
  mode = resolvedThemeMode(preferences.mode),
): Appearance {
  const id = selectedThemeId(preferences, mode);
  const preset = builtinThemeIds.includes(id as AppearancePreset)
    ? appearancePresets[id as AppearancePreset]
    : appearancePresets.modera;
  const override =
    mode === "dark" ? preferences.darkAppearance : preferences.lightAppearance;
  const seed = codexThemeSeed(id, mode);
  if (seed) {
    const colors = codexThemeColors(seed);
    return {
      ...appearancePresets.codex,
      ...override,
      colors: { ...colors, ...override?.colors },
    };
  }
  return (
    override ?? {
      ...preset,
      ...(builtinThemeIds.includes(id as AppearancePreset)
        ? {
            conversationWidth: 800,
            conversationWidthMode: "fixed" as const,
            conversationPadding: 32,
          }
        : {}),
      typography: resolveTypography(preferences),
    }
  );
}
export function themeAccent(
  preferences: ThemePreferences,
  mode = resolvedThemeMode(preferences.mode),
): string {
  const stored =
    mode === "dark" ? preferences.darkAccent : preferences.lightAccent;
  if (stored) return stored;
  const id = selectedThemeId(preferences, mode);
  const seed = codexThemeSeed(id, mode);
  if (seed) return seed.accent;
  return builtinThemeIds.includes(id as AppearancePreset)
    ? appearancePresetAccents[id as AppearancePreset]
    : preferences.accent;
}
export function isAvailableThemePlugin(
  item: import("@modera/contracts").PluginStatus,
): boolean {
  return (
    !!item.manifest.theme && item.effectiveEnabled && item.state === "active"
  );
}
let activeThemePlugin: {
  id: string;
  definition: import("@modera/contracts").PluginThemeDefinition;
  backgroundUrl: string | null;
} | null = null;

export function activeThemeBackground(id: string | undefined): string | null {
  return activeThemePlugin && activeThemePlugin.id === id
    ? activeThemePlugin.backgroundUrl
    : null;
}

export function setActiveThemePlugin(value: typeof activeThemePlugin): void {
  if (JSON.stringify(activeThemePlugin) === JSON.stringify(value)) return;
  if (
    activeThemePlugin?.backgroundUrl?.startsWith("blob:") &&
    activeThemePlugin.backgroundUrl !== value?.backgroundUrl
  )
    URL.revokeObjectURL(activeThemePlugin.backgroundUrl);
  activeThemePlugin = value;
  window.dispatchEvent(new Event(THEME_PACK_CHANGE_EVENT));
}

export async function resolveThemePlugin(
  id: string | undefined,
): Promise<typeof activeThemePlugin> {
  if (!id) return null;
  const project = await window.modera.projects.list();
  const { plugins } = await readPluginCatalog(project.activeId);
  const match = plugins.find(
    (item) => item.manifest.id === id && isAvailableThemePlugin(item),
  );
  if (
    !match?.manifest.theme ||
    !match.manifest.theme[resolvedThemeMode(readThemePreferences().mode)]
  )
    return null;
  if (
    activeThemePlugin?.id === id &&
    JSON.stringify(activeThemePlugin.definition) ===
      JSON.stringify(match.manifest.theme)
  )
    return activeThemePlugin;
  const backgroundData = match.manifest.theme.chatBackground
    ? await window.modera.plugins.themeBackground(id, project.activeId)
    : null;
  let backgroundUrl: string | null = null;
  if (backgroundData) {
    const matchData = /^data:(image\/(?:png|jpeg|webp));base64,(.*)$/.exec(
      backgroundData,
    );
    if (!matchData) throw new Error("Invalid theme image");
    const binary = atob(matchData[2]!);
    const bytes = Uint8Array.from(binary, (character) =>
      character.charCodeAt(0),
    );
    backgroundUrl = URL.createObjectURL(
      new Blob([bytes], { type: matchData[1]! }),
    );
  }
  return { id, definition: match.manifest.theme, backgroundUrl };
}

/** Resolve the same appearance tokens sent to isolated plugin views, without probing the DOM. */
export function pluginThemeSnapshot(
  preferences = readThemePreferences(),
): import("@modera/contracts").PluginSurfaceTheme {
  const mode = resolvedThemeMode(preferences.mode);
  const variables = appearanceVariables(
    themeAppearance(preferences, mode),
  ) as Record<string, string>;
  const resolve = (value: string): string => {
    if (!value.startsWith("light-dark(")) return value;
    const content = value.slice(11, -1);
    let depth = 0;
    for (let index = 0; index < content.length; index++) {
      if (content[index] === "(") depth++;
      else if (content[index] === ")") depth--;
      else if (content[index] === "," && depth === 0)
        return (
          mode === "dark" ? content.slice(index + 1) : content.slice(0, index)
        ).trim();
    }
    return value;
  };
  const color = (name: string) => resolve(variables[`--mu-${name}`] ?? "");
  const selected =
    activeThemePlugin?.id === themePluginIdFor(preferences)
      ? activeThemePlugin
      : null;
  if (selected) {
    const palette = selected.definition[mode];
    if (palette) {
      const { accent, ...colors } = palette;
      const override =
        mode === "dark"
          ? preferences.darkAppearance
          : preferences.lightAppearance;
      const custom = override?.colors ?? {};
      const radius =
        (mode === "dark"
          ? preferences.darkRadiusOverride
          : preferences.lightRadiusOverride) ??
        selected.definition.components.radius;
      return {
        pluginId: selected.id,
        mode,
        accent:
          (mode === "dark"
            ? preferences.darkAccent
            : preferences.lightAccent) ?? accent,
        colors: {
          ...colors,
          ...(custom.background ? { page: custom.background } : {}),
          ...(custom.surface
            ? { card: custom.surface, control: custom.surface }
            : {}),
          ...(custom.text ? { ink: custom.text } : {}),
          ...(custom.border ? { line: custom.border } : {}),
        },
        components: { ...selected.definition.components, radius },
      };
    }
  }
  return {
    mode,
    accent: themeAccent(preferences, mode),
    colors: {
      page: color("page"),
      card: color("card"),
      control: color("control"),
      ink: color("ink"),
      muted: codexThemeSeed(selectedThemeId(preferences, mode), mode)
        ? codexThemeColors(
            codexThemeSeed(selectedThemeId(preferences, mode), mode)!,
          ).muted
        : color("muted") || (mode === "dark" ? "#9297a0" : "#777d87"),
      line: color("line"),
      soft: codexThemeSeed(selectedThemeId(preferences, mode), mode)
        ? codexThemeColors(
            codexThemeSeed(selectedThemeId(preferences, mode), mode)!,
          ).soft
        : color("soft"),
    },
  };
}

export const defaultThemePreferences: ThemePreferences = {
  lightThemeId: "modera",
  darkThemeId: "modera",
  mode: "system",
  accent: "#ef6624",
  uiFont: "system",
  contentFont: "noto",
  codeFont: "system",
  uiSize: 14,
  contentSize: 14,
  codeSize: 12,
  lineHeight: 1.625,
  appearance: {
    ...appearancePresets.modera,
    conversationWidth: 800,
    conversationWidthMode: "fixed",
    conversationPadding: 32,
  },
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
    for (const value of [
      stored.appearance,
      stored.lightAppearance,
      stored.darkAppearance,
    ]) {
      if (
        value?.layout === "separated" &&
        value.palette === "modera" &&
        value.outerSpacing === 8 &&
        value.panelGap === 12 &&
        value.panelRadius === 18
      ) {
        value.layout = "connected";
        value.outerSpacing = 0;
        value.panelGap = 0;
        value.panelRadius = 0;
      }
    }
    const legacyPreset = (
      Object.keys(appearancePresets) as AppearancePreset[]
    ).find(
      (id) =>
        JSON.stringify(appearancePresets[id]) ===
        JSON.stringify(stored.appearance),
    );
    const migratedId = stored.themePluginId
      ? `plugin:${stored.themePluginId}`
      : "modera";
    const legacyAccent =
      !stored.lightThemeId &&
      !stored.themePluginId &&
      !(
        (legacyPreset ?? "modera") === "modera" &&
        stored.accent?.toLowerCase() === "#3978f6"
      ) &&
      /^#[0-9a-f]{6}$/i.test(stored.accent ?? "") &&
      stored.accent!.toLowerCase() !==
        appearancePresetAccents[
          (legacyPreset ?? "modera") as AppearancePreset
        ].toLowerCase()
        ? stored.accent
        : undefined;
    return {
      ...(typeof stored.themePluginId === "string" &&
      /^[a-z][a-z0-9.-]{0,119}$/.test(stored.themePluginId)
        ? { themePluginId: stored.themePluginId }
        : {}),
      lightThemeId:
        typeof stored.lightThemeId === "string" &&
        /^(?:modera|warm-ink|codex:[a-z][a-z0-9-]{0,119}|plugin:[a-z][a-z0-9.-]{0,119})$/.test(
          stored.lightThemeId,
        )
          ? stored.lightThemeId
          : migratedId,
      darkThemeId:
        typeof stored.darkThemeId === "string" &&
        /^(?:modera|warm-ink|codex:[a-z][a-z0-9-]{0,119}|plugin:[a-z][a-z0-9.-]{0,119})$/.test(
          stored.darkThemeId,
        )
          ? stored.darkThemeId
          : migratedId,
      ...(stored.lightAppearance
        ? { lightAppearance: resolveAppearance(stored.lightAppearance) }
        : !legacyPreset && stored.appearance
          ? { lightAppearance: resolveAppearance(stored.appearance) }
          : {}),
      ...(stored.darkAppearance
        ? { darkAppearance: resolveAppearance(stored.darkAppearance) }
        : !legacyPreset && stored.appearance
          ? { darkAppearance: resolveAppearance(stored.appearance) }
          : {}),
      ...(stored.lightAccent && /^#[0-9a-f]{6}$/i.test(stored.lightAccent)
        ? { lightAccent: stored.lightAccent }
        : legacyAccent
          ? { lightAccent: legacyAccent }
          : {}),
      ...(stored.darkAccent && /^#[0-9a-f]{6}$/i.test(stored.darkAccent)
        ? { darkAccent: stored.darkAccent }
        : legacyAccent
          ? { darkAccent: legacyAccent }
          : {}),
      ...(typeof stored.lightRadiusOverride === "number"
        ? {
            lightRadiusOverride: numberInRange(
              stored.lightRadiusOverride,
              10,
              0,
              24,
            ),
          }
        : {}),
      ...(typeof stored.darkRadiusOverride === "number"
        ? {
            darkRadiusOverride: numberInRange(
              stored.darkRadiusOverride,
              10,
              0,
              24,
            ),
          }
        : {}),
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
      contentSize: numberInRange(stored.contentSize, 14, 13, 20),
      codeSize: numberInRange(stored.codeSize, 12, 10, 18),
      lineHeight: numberInRange(stored.lineHeight, 1.625, 1.4, 2),
      appearance: resolveAppearance({
        ...(stored.appearance && typeof stored.appearance === "object"
          ? stored.appearance
          : {}),
        typography: stored.appearance?.typography ?? resolveTypography(stored),
      }),
    } as ThemePreferences;
  } catch {
    return defaultThemePreferences;
  }
}

export function applyThemePreferences(preferences: ThemePreferences): void {
  const root = document.documentElement;
  const appearance = themeAppearance(preferences);
  const typography = appearance.typography;
  const dark =
    preferences.mode === "dark" ||
    (preferences.mode === "system" &&
      matchMedia("(prefers-color-scheme: dark)").matches);
  root.dataset.theme = dark ? "dark" : "light";
  root.dataset.layout = appearance.layout;
  root.dataset.executionStyle = appearance.execution;
  for (const key of [
    "--mu-page",
    "--mu-card",
    "--mu-control",
    "--mu-ink",
    "--mu-line",
    "--app-bg",
    "--surface",
    "--text",
    "--border",
    "--border-strong",
  ])
    root.style.removeProperty(key);
  const palette = appearance.colors;
  for (const [key, value] of Object.entries({
    "--app-bg": palette.background,
    "--surface": palette.surface,
    "--text": palette.text,
    "--border": palette.border,
    "--border-strong": palette.border,
  }))
    if (value) root.style.setProperty(key, value);
  for (const [key, value] of Object.entries(appearanceVariables(appearance)))
    root.style.setProperty(key, String(value));
  const seed = codexThemeSeed(
    selectedThemeId(preferences),
    dark ? "dark" : "light",
  );
  if (seed) root.style.setProperty("--mu-soft", codexThemeColors(seed).soft);
  root.style.setProperty(
    "--mu-accent",
    pluginThemeSnapshot(preferences).accent,
  );
  document
    .querySelectorAll<HTMLElement>(".desktop-settings-ui")
    .forEach((scope) =>
      scope.style.setProperty(
        "--mu-accent",
        pluginThemeSnapshot(preferences).accent,
      ),
    );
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
  const stored = { ...preferences };
  delete stored.themePluginId;
  localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(stored));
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
