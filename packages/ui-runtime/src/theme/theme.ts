import type { ApplicationPlatform } from "@yomni/contracts/platform-window";
import {
  applicationServices,
  observeServiceEvents,
} from "@yomni/plugin-sdk/application-clients";
import { reportOperationError } from "../features/errors/operation-error-events";
import { preferenceKey, readPreference } from "./preference-storage";
import { codexThemeSeed, codexThemeColors } from "./codex-themes";
import { nativeTitlebarColors } from "./native-titlebar";
import {
  normalizeWelcomeBackground,
  welcomeBackground,
  type WelcomeBackgroundId,
} from "./welcome-backgrounds";
import {
  observeTitlebarBackdrops,
  type TitlebarBackdrop,
} from "./native-titlebar-backdrops";
import {
  appearancePresets,
  appearancePresetAccents,
  appearanceVariables,
  resolveAppearance,
  resolveTypography,
  defaultTypography,
  typographyFontFamilies,
  typographyCodeFontFamilies,
  type Appearance,
  type AppearancePreset,
} from "@yomni/ui/appearance";
export type ThemeMode = "system" | "light" | "dark";
export type UiFont = "system" | "noto" | "yahei";
export type ContentFont = "ui" | "noto" | "yahei";
export type CodeFont = "system" | "consolas";

export interface ThemePreferences {
  welcomeBackgroundId?: WelcomeBackgroundId | undefined;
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
export const THEME_CHANGE_EVENT = "yomni.theme-change";
export const THEME_PACK_CHANGE_EVENT = "yomni.theme-pack-change";
let titlebarBackdrops: readonly TitlebarBackdrop[] = [];
export const builtinThemeIds: readonly AppearancePreset[] = [
  "yomni",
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
    : appearancePresets.yomni;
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
  item: import("@yomni/contracts").PluginStatus,
): boolean {
  return (
    !!item.manifest.theme && item.effectiveEnabled && item.state === "active"
  );
}
let activeThemePlugin: {
  id: string;
  definition: import("@yomni/contracts").PluginThemeDefinition;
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
  platform: ApplicationPlatform,
): Promise<typeof activeThemePlugin> {
  if (!id) return null;
  const { plugins } = await applicationServices(platform).plugins.select({ id });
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
    ? await applicationServices(platform).plugins.themeBackground({ owner: id })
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
): import("@yomni/contracts").PluginSurfaceTheme {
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
  const color = (name: string) => resolve(variables[`--yomni-${name}`] ?? "");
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
  welcomeBackgroundId: "none",
  lightThemeId: "yomni",
  darkThemeId: "yomni",
  mode: "system",
  accent: "#4141fd",
  ...defaultTypography,
  appearance: {
    ...appearancePresets.yomni,
    conversationWidth: 800,
    conversationWidthMode: "fixed",
    conversationPadding: 32,
  },
};

const uiFonts = typographyFontFamilies;
const codeFonts = typographyCodeFontFamilies;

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
    const typography = resolveTypography(stored);
    for (const value of [
      stored.appearance,
      stored.lightAppearance,
      stored.darkAppearance,
    ]) {
      if (
        value?.layout === "separated" &&
        value.palette === "yomni" &&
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
      : "yomni";
    const legacyAccent =
      !stored.lightThemeId &&
      !stored.themePluginId &&
      !(
        (legacyPreset ?? "yomni") === "yomni" &&
        ["#3978f6", "#ef6624"].includes(stored.accent?.toLowerCase() ?? "")
      ) &&
      /^#[0-9a-f]{6}$/i.test(stored.accent ?? "") &&
      stored.accent!.toLowerCase() !==
        appearancePresetAccents[
          (legacyPreset ?? "yomni") as AppearancePreset
        ].toLowerCase()
        ? stored.accent
        : undefined;
    return {
      welcomeBackgroundId: normalizeWelcomeBackground(
        stored.welcomeBackgroundId,
      ),
      ...(typeof stored.themePluginId === "string" &&
      /^[a-z][a-z0-9.-]{0,119}$/.test(stored.themePluginId)
        ? { themePluginId: stored.themePluginId }
        : {}),
      lightThemeId:
        typeof stored.lightThemeId === "string" &&
        /^(?:yomni|warm-ink|codex:[a-z][a-z0-9-]{0,119}|plugin:[a-z][a-z0-9.-]{0,119})$/.test(
          stored.lightThemeId,
        )
          ? stored.lightThemeId
          : migratedId,
      darkThemeId:
        typeof stored.darkThemeId === "string" &&
        /^(?:yomni|warm-ink|codex:[a-z][a-z0-9-]{0,119}|plugin:[a-z][a-z0-9.-]{0,119})$/.test(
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
      ...typography,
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

export function applyThemePreferences(
  preferences: ThemePreferences,
  platform?: ApplicationPlatform,
): void {
  const root = document.documentElement;
  const appearance = themeAppearance(preferences);
  const typography = appearance.typography;
  const dark =
    preferences.mode === "dark" ||
    (preferences.mode === "system" &&
      matchMedia("(prefers-color-scheme: dark)").matches);
  root.dataset.theme = dark ? "dark" : "light";
  const background = welcomeBackground(preferences.welcomeBackgroundId);
  if (background) {
    root.style.setProperty(
      "--welcome-background-image",
      `url("${background.image}")`,
    );
    // Keep theme foregrounds readable when artwork and application use different modes.
    root.style.setProperty(
      "--welcome-background-wash-opacity",
      background.tone === (dark ? "dark" : "light") ? "6%" : "82%",
    );
  } else {
    root.style.removeProperty("--welcome-background-image");
    root.style.removeProperty("--welcome-background-wash-opacity");
  }
  root.dataset.layout = appearance.layout;
  root.dataset.executionStyle = appearance.execution;
  for (const key of [
    "--yomni-page",
    "--yomni-card",
    "--yomni-control",
    "--yomni-ink",
    "--yomni-line",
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
  if (seed) root.style.setProperty("--yomni-soft", codexThemeColors(seed).soft);
  root.style.setProperty(
    "--yomni-accent",
    pluginThemeSnapshot(preferences).accent,
  );
  document
    .querySelectorAll<HTMLElement>(".desktop-settings-ui")
    .forEach((scope) =>
      scope.style.setProperty(
        "--yomni-accent",
        pluginThemeSnapshot(preferences).accent,
      ),
    );
  const native = pluginThemeSnapshot(preferences);
  const pageColor = native.colors.page ?? (dark ? "#17181a" : "#ffffff");
  // Update chrome before resolving its CSS colors, including during theme switches.
  root.style.setProperty("--yomni-chrome-page", pageColor);
  root.style.setProperty(
    "--yomni-chrome-ink",
    native.colors.ink ?? (dark ? "#ececec" : "#222222"),
  );
  void platform?.window
    .setAppearance({
      backgroundColor: pageColor,
      titleBar: nativeTitlebarColors(
        pageColor,
        native.colors.ink ?? (dark ? "#ececec" : "#222222"),
        titlebarBackdrops,
      ),
    })
    .catch(console.warn);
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

function cacheThemePreferences(
  preferences: ThemePreferences,
  platform: ApplicationPlatform,
): void {
  const stored = { ...preferences };
  delete stored.themePluginId;
  localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(stored));
  applyThemePreferences(preferences, platform);
  window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
}

export function saveThemePreferences(
  preferences: ThemePreferences,
  platform: ApplicationPlatform,
): void {
  const previous = readThemePreferences().mode;
  cacheThemePreferences(preferences, platform);
  if (previous !== preferences.mode)
    void applicationServices(platform)
      .appearance.setMode(preferences.mode)
      .catch(reportOperationError);
}

/** Cached appearance paints immediately; the owner snapshot and changes remain authoritative. */
export function mountAppearancePreferences(
  platform: ApplicationPlatform,
): () => void {
  let revision = -1;
  let active = true;
  const accept = (
    snapshot: import("@yomni/contracts/application-appearance").ApplicationAppearanceSnapshot,
  ) => {
    if (!active || snapshot.revision < revision) return;
    revision = snapshot.revision;
    if (readThemePreferences().mode !== snapshot.mode)
      cacheThemePreferences(
        { ...readThemePreferences(), mode: snapshot.mode },
        platform,
      );
  };
  const unsubscribe = observeServiceEvents(
    (signal) => applicationServices(platform).appearance.changes({ signal }),
    accept,
  );
  void applicationServices(platform)
    .appearance.snapshot()
    .then(accept)
    .catch(console.warn);
  return () => {
    active = false;
    unsubscribe();
  };
}

export function initializeTheme(platform: ApplicationPlatform): void {
  const apply = () => applyThemePreferences(readThemePreferences(), platform);
  apply();
  const stopBackdrops = observeTitlebarBackdrops((backdrops) => {
    titlebarBackdrops = backdrops;
    apply();
  });
  window.addEventListener("pagehide", stopBackdrops, { once: true });
  window.addEventListener(THEME_PACK_CHANGE_EVENT, apply);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    apply();
    window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
  });
}
