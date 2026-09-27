import type { CSSProperties } from "react";

export type ExecutionStyle = "cards" | "timeline" | "compact";

export interface ThemeConfiguration {
  mode: "system" | "light" | "dark";
  accent: string;
  appearance: Appearance;
}
export function resolveThemeConfiguration(value?: unknown): ThemeConfiguration {
  const input = value && typeof value === "object" ? value as Partial<ThemeConfiguration> : {};
  return {
    mode: input.mode === "light" || input.mode === "dark" ? input.mode : "system",
    accent: typeof input.accent === "string" && /^#[0-9a-f]{6}$/i.test(input.accent) ? input.accent : "#3978f6",
    appearance: resolveAppearance(input.appearance),
  };
}
export function serializeThemeConfiguration(value: ThemeConfiguration): string {
  return JSON.stringify({ version: 2, ...resolveThemeConfiguration(value) }, null, 2);
}
export function parseThemeConfiguration(text: string, fallback?: ThemeConfiguration): ThemeConfiguration {
  const value = JSON.parse(text);
  if (!value || typeof value !== "object" || !value.appearance || typeof value.appearance !== "object" || Array.isArray(value.appearance)) throw new Error("Invalid theme configuration");
  if (value.version === 1) return { ...resolveThemeConfiguration(fallback), appearance: parseAppearance(text) };
  if (value.version !== 2 || !["system", "light", "dark"].includes(value.mode) || typeof value.accent !== "string" || !/^#[0-9a-f]{6}$/i.test(value.accent)) throw new Error("Invalid theme configuration");
  return resolveThemeConfiguration(value);
}
export interface Typography {
  uiFont: "system" | "noto" | "yahei";
  contentFont: "ui" | "noto" | "yahei";
  codeFont: "system" | "consolas";
  uiSize: number;
  contentSize: number;
  codeSize: number;
  lineHeight: number;
}
export const defaultTypography: Typography = { uiFont: "system", contentFont: "noto", codeFont: "system", uiSize: 14, contentSize: 15, codeSize: 12, lineHeight: 1.625 };
export function resolveTypography(input: unknown): Typography {
  const value = input && typeof input === "object" ? input as Partial<Typography> : {};
  const number = (key: "uiSize" | "contentSize" | "codeSize" | "lineHeight", min: number, max: number) => typeof value[key] === "number" && Number.isFinite(value[key]) ? Math.min(max, Math.max(min, value[key]!)) : defaultTypography[key];
  return { uiFont: value.uiFont === "noto" || value.uiFont === "yahei" ? value.uiFont : "system", contentFont: value.contentFont === "ui" || value.contentFont === "yahei" ? value.contentFont : "noto", codeFont: value.codeFont === "consolas" ? "consolas" : "system", uiSize: number("uiSize", 12, 20), contentSize: number("contentSize", 12, 24), codeSize: number("codeSize", 10, 20), lineHeight: number("lineHeight", 1.2, 2) };
}
export interface Appearance {
  layout: "separated" | "connected";
  execution: ExecutionStyle;
  messageStyle: "bubble" | "plain";
  outerSpacing: number;
  panelGap: number;
  panelRadius: number;
  sidebarWidth: number;
  conversationWidth: number;
  conversationPadding: number;
  controlRadius: number;
  shadow: "none" | "soft";
  density: "comfortable" | "compact";
  motion: "system" | "reduced";
  motionSpeed: number;
  motionIntensity: number;
  colors: Partial<Record<"background" | "surface" | "text" | "border", string>>;
  typography: Typography;
}
export type AppearancePreset = "modera" | "codex" | "compact" | "soft";
const base = { motionSpeed: 1, motionIntensity: 1, messageStyle: "bubble", controlRadius: 10, shadow: "soft", density: "comfortable", motion: "system", colors: {}, typography: defaultTypography } as const;
export const appearancePresets: Record<AppearancePreset, Readonly<Appearance>> = {
  modera: { ...base, layout: "separated", execution: "cards", outerSpacing: 8, panelGap: 12, panelRadius: 18, sidebarWidth: 256, conversationWidth: 800, conversationPadding: 20 },
  codex: { ...base, shadow: "none", layout: "connected", execution: "timeline", outerSpacing: 0, panelGap: 0, panelRadius: 0, sidebarWidth: 260, conversationWidth: 800, conversationPadding: 20 },
  compact: { ...base, controlRadius: 6, shadow: "none", density: "compact", layout: "connected", execution: "compact", outerSpacing: 0, panelGap: 0, panelRadius: 0, sidebarWidth: 224, conversationWidth: 760, conversationPadding: 16 },
  soft: { ...base, controlRadius: 14, layout: "separated", execution: "cards", outerSpacing: 12, panelGap: 16, panelRadius: 24, sidebarWidth: 264, conversationWidth: 840, conversationPadding: 24 },
};
/** Validate persisted or imported configuration before using it as CSS. */
export function resolveAppearance(input: unknown = {}): Appearance {
  const value = input && typeof input === "object" && !Array.isArray(input) ? input as Partial<Appearance> : {};
  const defaults = appearancePresets.modera;
  const number = (key: keyof Appearance, min: number, max: number) => {
    const candidate = value[key];
    return typeof candidate === "number" && Number.isFinite(candidate) ? Math.min(max, Math.max(min, candidate)) : defaults[key] as number;
  };
  return {
    messageStyle: value.messageStyle === "plain" ? "plain" : "bubble",
    typography: resolveTypography(value.typography),
    controlRadius: number("controlRadius", 0, 24),
    shadow: value.shadow === "none" ? "none" : "soft",
    density: value.density === "compact" ? "compact" : "comfortable",
    motionSpeed: number("motionSpeed", .5, 2),
    motionIntensity: number("motionIntensity", 0, 1),
    motion: value.motion === "reduced" ? "reduced" : "system",
    colors: Object.fromEntries((["background", "surface", "text", "border"] as const).flatMap(key => {
      const color = value.colors?.[key];
      return typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color) ? [[key, color]] : [];
    })),
    layout: value.layout === "connected" ? "connected" : "separated",
    execution: value.execution === "timeline" || value.execution === "compact" ? value.execution : "cards",
    outerSpacing: number("outerSpacing", 0, 40), panelGap: number("panelGap", 0, 40), panelRadius: number("panelRadius", 0, 40),
    sidebarWidth: number("sidebarWidth", 180, 400), conversationWidth: number("conversationWidth", 480, 1400), conversationPadding: number("conversationPadding", 0, 48),
  };
}
export function serializeAppearance(appearance: Appearance): string {
  return JSON.stringify({ version: 1, appearance: resolveAppearance(appearance) }, null, 2);
}
export function parseAppearance(text: string): Appearance {
  const file = JSON.parse(text) as { version?: unknown; appearance?: unknown } | null;
  if (!file || file.version !== 1 || !file.appearance || typeof file.appearance !== "object" || Array.isArray(file.appearance)) throw new Error("Invalid appearance file");
  return resolveAppearance(file.appearance);
}
export function appearanceVariables(value: Appearance): CSSProperties {
  const fonts = { system: 'system-ui, "Segoe UI", "Microsoft YaHei UI", sans-serif', noto: '"Noto Sans SC", "Microsoft YaHei", sans-serif', yahei: '"Microsoft YaHei UI", sans-serif' };
  const typography = value.typography;
  return {
    "--mu-motion-time-scale": 1 / value.motionSpeed,
    "--mu-font": fonts[typography.uiFont],
    "--mu-content-font": typography.contentFont === "ui" ? fonts[typography.uiFont] : fonts[typography.contentFont],
    "--mu-code-font": typography.codeFont === "consolas" ? 'Consolas, monospace' : 'ui-monospace, "SFMono-Regular", Consolas, monospace',
    "--mu-ui-size": `${typography.uiSize}px`, "--mu-content-size": `${typography.contentSize}px`, "--mu-code-size": `${typography.codeSize}px`, "--mu-content-line-height": typography.lineHeight,
    "--mu-chat-outer-spacing": `${value.outerSpacing}px`, "--mu-chat-panel-gap": `${value.layout === "connected" ? 0 : value.panelGap}px`,
    "--mu-chat-panel-radius": `${value.layout === "connected" ? 0 : value.panelRadius}px`, "--mu-chat-sidebar-width": `${value.sidebarWidth}px`,
    "--mu-conversation-width": `${value.conversationWidth}px`, "--mu-conversation-padding": `${value.conversationPadding}px`,
    "--mu-control-radius": `${value.controlRadius}px`,
    "--mu-elevation": value.shadow === "none" ? "none" : "0 12px 32px rgb(25 35 55 / .07)",
    ...(value.colors.background ? { "--mu-page": value.colors.background } : {}),
    ...(value.colors.surface ? { "--mu-card": value.colors.surface, "--mu-control": value.colors.surface } : {}),
    ...(value.colors.text ? { "--mu-ink": value.colors.text } : {}),
    ...(value.colors.border ? { "--mu-line": value.colors.border } : {}),
  } as CSSProperties;
}
