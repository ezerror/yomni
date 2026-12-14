import type { CSSProperties } from "react";

export type ExecutionStyle = "standard";

export interface ThemeConfiguration {
  mode: "system" | "light" | "dark";
  accent: string;
  appearance: Appearance;
}
export function resolveThemeConfiguration(value?: unknown): ThemeConfiguration {
  const input =
    value && typeof value === "object"
      ? (value as Partial<ThemeConfiguration>)
      : {};
  return {
    mode:
      input.mode === "light" || input.mode === "dark" ? input.mode : "system",
    accent:
      typeof input.accent === "string" && /^#[0-9a-f]{6}$/i.test(input.accent)
        ? input.accent
        : "#4141fd",
    appearance: resolveAppearance(input.appearance),
  };
}
export function serializeThemeConfiguration(value: ThemeConfiguration): string {
  return JSON.stringify(
    { version: 2, ...resolveThemeConfiguration(value) },
    null,
    2,
  );
}
export function parseThemeConfiguration(
  text: string,
  fallback?: ThemeConfiguration,
): ThemeConfiguration {
  const value = JSON.parse(text);
  if (
    !value ||
    typeof value !== "object" ||
    !value.appearance ||
    typeof value.appearance !== "object" ||
    Array.isArray(value.appearance)
  )
    throw new Error("Invalid theme configuration");
  if (value.version === 1)
    return {
      ...resolveThemeConfiguration(fallback),
      appearance: parseAppearance(text),
    };
  if (
    value.version !== 2 ||
    !["system", "light", "dark"].includes(value.mode) ||
    typeof value.accent !== "string" ||
    !/^#[0-9a-f]{6}$/i.test(value.accent)
  )
    throw new Error("Invalid theme configuration");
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
// Match the shipped desktop stacks; let the OS resolve missing CJK glyphs.
export const typographyFontFamilies = {
  system: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  noto: '"Noto Sans CJK SC", "Noto Sans SC", "Microsoft YaHei", sans-serif',
  yahei: '"Microsoft YaHei UI", "Microsoft YaHei", sans-serif',
} as const;
export const typographyCodeFontFamilies = {
  system:
    'ui-monospace, "SFMono-Regular", "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
  consolas: 'Consolas, "Liberation Mono", monospace',
} as const;
export const defaultTypography: Typography = {
  uiFont: "system",
  contentFont: "ui",
  codeFont: "system",
  uiSize: 14,
  contentSize: 14,
  codeSize: 12,
  lineHeight: 1.625,
};
export function resolveTypography(input: unknown): Typography {
  let value =
    input && typeof input === "object" ? (input as Partial<Typography>) : {};
  // Migrate only the complete old default profiles, not custom typography.
  const legacyDefault =
    value.uiFont === "system" &&
    value.contentFont === "noto" &&
    value.codeFont === "system" &&
    value.uiSize === 14 &&
    (value.contentSize === 14 || value.contentSize === 15) &&
    value.codeSize === 12 &&
    value.lineHeight === 1.625;
  const interDefault =
    value.uiFont === "system" &&
    value.contentFont === "ui" &&
    value.codeFont === "system" &&
    value.uiSize === 14 &&
    value.contentSize === 14 &&
    value.codeSize === 13 &&
    (value.lineHeight === 1.65 || value.lineHeight === 1.625);
  if (legacyDefault || interDefault) value = { ...defaultTypography };
  const number = (
    key: "uiSize" | "contentSize" | "codeSize" | "lineHeight",
    min: number,
    max: number,
  ) =>
    typeof value[key] === "number" && Number.isFinite(value[key])
      ? Math.min(max, Math.max(min, value[key]!))
      : defaultTypography[key];
  return {
    uiFont:
      value.uiFont === "noto" || value.uiFont === "yahei"
        ? value.uiFont
        : "system",
    contentFont:
      value.contentFont === "noto" || value.contentFont === "yahei"
        ? value.contentFont
        : "ui",
    codeFont: value.codeFont === "consolas" ? "consolas" : "system",
    uiSize: number("uiSize", 12, 20),
    contentSize: number("contentSize", 12, 24),
    codeSize: number("codeSize", 10, 20),
    lineHeight: number("lineHeight", 1.2, 2),
  };
}
export interface Appearance {
  palette: "yomni" | "warm-ink" | "codex" | "graphite" | "warm" | "neutral";
  layout: "separated" | "connected";
  execution: ExecutionStyle;
  executionOverflow: "expanded" | "scroll";
  messageStyle: "bubble" | "plain";
  outerSpacing: number;
  panelGap: number;
  panelRadius: number;
  sidebarWidth: number;
  conversationWidth: number;
  conversationWidthMode: "auto" | "fixed";
  conversationPadding: number;
  controlRadius: number;
  shadow: "none" | "soft";
  density: "comfortable" | "compact";
  motion: "system" | "reduced";
  motionSpeed: number;
  waveMotion?: boolean;
  motionIntensity: number;
  colors: Partial<Record<"background" | "surface" | "text" | "border", string>>;
  typography: Typography;
}
export type AppearancePreset =
  | "yomni"
  | "warm-ink"
  | "codex"
  | "compact"
  | "soft"
  | "neutral";
const base = {
  conversationWidthMode: "auto",
  executionOverflow: "expanded",
  palette: "yomni",
  motionSpeed: 1,
  motionIntensity: 1,
  messageStyle: "bubble",
  controlRadius: 10,
  shadow: "soft",
  density: "comfortable",
  motion: "system",
  colors: {},
  typography: defaultTypography,
} as const;
export const appearancePresets: Record<
  AppearancePreset,
  Readonly<Appearance>
> = {
  neutral: {
    ...base,
    palette: "neutral",
    shadow: "none",
    layout: "separated",
    execution: "standard",
    outerSpacing: 8,
    panelGap: 10,
    panelRadius: 14,
    sidebarWidth: 256,
    conversationWidth: 900,
    conversationPadding: 20,
  },
  yomni: {
    ...base,
    layout: "connected",
    execution: "standard",
    outerSpacing: 0,
    panelGap: 0,
    panelRadius: 0,
    sidebarWidth: 256,
    conversationWidth: 800,
    conversationPadding: 20,
  },
  "warm-ink": {
    ...base,
    palette: "warm-ink",
    layout: "connected",
    execution: "standard",
    outerSpacing: 0,
    panelGap: 0,
    panelRadius: 0,
    sidebarWidth: 256,
    conversationWidth: 800,
    conversationPadding: 20,
  },
  codex: {
    ...base,
    palette: "codex",
    shadow: "none",
    layout: "connected",
    execution: "standard",
    outerSpacing: 0,
    panelGap: 0,
    panelRadius: 0,
    sidebarWidth: 260,
    conversationWidth: 800,
    conversationPadding: 20,
  },
  compact: {
    ...base,
    palette: "graphite",
    controlRadius: 6,
    shadow: "none",
    density: "compact",
    layout: "connected",
    execution: "standard",
    outerSpacing: 0,
    panelGap: 0,
    panelRadius: 0,
    sidebarWidth: 224,
    conversationWidth: 760,
    conversationPadding: 16,
  },
  soft: {
    ...base,
    palette: "warm",
    controlRadius: 14,
    layout: "separated",
    execution: "standard",
    outerSpacing: 12,
    panelGap: 16,
    panelRadius: 24,
    sidebarWidth: 264,
    conversationWidth: 840,
    conversationPadding: 24,
  },
};
export const appearancePresetAccents: Record<AppearancePreset, string> = {
  neutral: "#667085",
  yomni: "#4141fd",
  "warm-ink": "#c4492d",
  codex: "#10a37f",
  compact: "#7c6cf2",
  soft: "#d16f4d",
};
/** Validate persisted or imported configuration before using it as CSS. */
export function resolveAppearance(input: unknown = {}): Appearance {
  const value =
    input && typeof input === "object" && !Array.isArray(input)
      ? (input as Partial<Appearance>)
      : {};
  const defaults = appearancePresets.yomni;
  const number = (key: keyof Appearance, min: number, max: number) => {
    const candidate = value[key];
    return typeof candidate === "number" && Number.isFinite(candidate)
      ? Math.min(max, Math.max(min, candidate))
      : (defaults[key] as number);
  };
  return {
    palette:
      value.palette === "warm-ink" ||
      value.palette === "codex" ||
      value.palette === "graphite" ||
      value.palette === "warm" ||
      value.palette === "neutral"
        ? value.palette
        : "yomni",
    conversationWidthMode:
      value.conversationWidthMode === "fixed" ||
      (value.conversationWidthMode === undefined &&
        typeof value.conversationWidth === "number" &&
        ![760, 800, 840].includes(value.conversationWidth))
        ? "fixed"
        : "auto",
    messageStyle: value.messageStyle === "plain" ? "plain" : "bubble",
    typography: resolveTypography(value.typography),
    controlRadius: number("controlRadius", 0, 24),
    shadow: value.shadow === "none" ? "none" : "soft",
    density: value.density === "compact" ? "compact" : "comfortable",
    motionSpeed: number("motionSpeed", 0.5, 2),
    ...(value.waveMotion === false ? { waveMotion: false } : {}),
    motionIntensity: number("motionIntensity", 0, 1),
    motion: value.motion === "reduced" ? "reduced" : "system",
    colors: Object.fromEntries(
      (["background", "surface", "text", "border"] as const).flatMap((key) => {
        const color = value.colors?.[key];
        return typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)
          ? [[key, color]]
          : [];
      }),
    ),
    layout: value.layout === "connected" ? "connected" : "separated",
    execution: "standard",
    executionOverflow:
      value.executionOverflow === "scroll" ? "scroll" : "expanded",
    outerSpacing: number("outerSpacing", 0, 40),
    panelGap: number("panelGap", 0, 40),
    panelRadius: number("panelRadius", 0, 40),
    sidebarWidth: number("sidebarWidth", 180, 400),
    conversationWidth: number("conversationWidth", 480, 1400),
    conversationPadding: number("conversationPadding", 0, 48),
  };
}
export function serializeAppearance(appearance: Appearance): string {
  return JSON.stringify(
    { version: 1, appearance: resolveAppearance(appearance) },
    null,
    2,
  );
}
export function parseAppearance(text: string): Appearance {
  const file = JSON.parse(text) as {
    version?: unknown;
    appearance?: unknown;
  } | null;
  if (
    !file ||
    file.version !== 1 ||
    !file.appearance ||
    typeof file.appearance !== "object" ||
    Array.isArray(file.appearance)
  )
    throw new Error("Invalid appearance file");
  return resolveAppearance(file.appearance);
}
export function appearanceVariables(value: Appearance): CSSProperties {
  const fonts = typographyFontFamilies;
  const typography = value.typography;
  const palettes = {
    neutral: {
      page: "light-dark(#ffffff,#18191b)",
      card: "light-dark(#f5f5f6,#222326)",
      control: "light-dark(#f0f0f2,#2a2b2f)",
      ink: "light-dark(#25262b,#ececef)",
      line: "light-dark(#e5e5e8,#38393d)",
      soft: "light-dark(#f3f3f5,#2b2c30)",
    },
    yomni: {
      page: "light-dark(#ffffff,#17191d)",
      card: "light-dark(#ffffff,#20232a)",
      control: "light-dark(#fbfcfe,#252830)",
      ink: "light-dark(#191b20,#ecedf0)",
      line: "light-dark(rgba(35,40,52,.10),rgba(238,241,248,.10))",
      soft: "light-dark(rgba(30,38,55,.055),rgba(255,255,255,.065))",
    },
    "warm-ink": {
      page: "light-dark(#faf6ee,#201c19)",
      card: "light-dark(#f2e9db,#2a2420)",
      control: "light-dark(#fffaf2,#342b25)",
      ink: "light-dark(#35271f,#f4e6d5)",
      line: "light-dark(#d6c5b0,#574538)",
      soft: "light-dark(#ebe0d0,#382d25)",
    },
    codex: {
      page: "light-dark(#ffffff,#171717)",
      card: "light-dark(#f7f7f7,#212121)",
      control: "light-dark(#eeeeee,#2a2a2a)",
      ink: "light-dark(#202123,#ececec)",
      line: "light-dark(#e5e5e5,#383838)",
      soft: "light-dark(#f1f1f1,#272727)",
    },
    graphite: {
      page: "light-dark(#f7f8fa,#15171b)",
      card: "light-dark(#ffffff,#1d2026)",
      control: "light-dark(#f0f2f5,#252931)",
      ink: "light-dark(#20242b,#eef0f4)",
      line: "light-dark(#dfe2e8,#343840)",
      soft: "light-dark(#eceff3,#252931)",
    },
    warm: {
      page: "light-dark(#fffaf7,#1d1917)",
      card: "light-dark(#faf1eb,#27211e)",
      control: "light-dark(#f5e8df,#302824)",
      ink: "light-dark(#302722,#f3ebe6)",
      line: "light-dark(#e8d9cf,#453a34)",
      soft: "light-dark(#f2e5dc,#342b27)",
    },
  } as const;
  const palette = palettes[value.palette];
  return {
    "--yomni-motion-time-scale": 1 / value.motionSpeed,
    "--yomni-font": fonts[typography.uiFont],
    "--yomni-content-font":
      typography.contentFont === "ui"
        ? fonts[typography.uiFont]
        : fonts[typography.contentFont],
    "--yomni-code-font": typographyCodeFontFamilies[typography.codeFont],
    "--yomni-font-weight-normal": 400,
    "--yomni-font-ui-weight": 430,
    "--yomni-content-weight": 430,
    "--yomni-code-weight": 430,
    "--yomni-code-line-height": "max(1.5em, 20px)",
    "--yomni-ui-size": `${typography.uiSize}px`,
    "--yomni-content-size": `${typography.contentSize}px`,
    "--yomni-code-size": `${typography.codeSize}px`,
    "--yomni-content-line-height": typography.lineHeight,
    "--yomni-chat-outer-spacing": `${value.outerSpacing}px`,
    "--yomni-chat-panel-gap": `${value.layout === "connected" ? 0 : value.panelGap}px`,
    "--yomni-chat-panel-radius": `${value.layout === "connected" ? 0 : value.panelRadius}px`,
    "--yomni-chat-sidebar-width": `${value.sidebarWidth}px`,
    "--yomni-conversation-width":
      value.conversationWidthMode === "auto"
        ? "calc(var(--yomni-responsive-conversation-width, 720px) + 2 * var(--yomni-conversation-padding))"
        : `${value.conversationWidth}px`,
    "--yomni-conversation-padding": `${value.conversationPadding}px`,
    "--yomni-control-radius": `${value.controlRadius}px`,
    "--yomni-elevation":
      value.shadow === "none" ? "none" : "0 12px 32px rgb(25 35 55 / .07)",
    "--yomni-page": value.colors.background ?? palette.page,
    "--yomni-card": value.colors.surface ?? palette.card,
    "--yomni-control": value.colors.surface ?? palette.control,
    "--yomni-ink": value.colors.text ?? palette.ink,
    "--yomni-line": value.colors.border ?? palette.line,
    "--yomni-soft": palette.soft,
    "--yomni-muted":
      value.palette === "warm-ink"
        ? "light-dark(#786450,#bda58e)"
        : "light-dark(#777d87,#9297a0)",
  } as CSSProperties;
}
