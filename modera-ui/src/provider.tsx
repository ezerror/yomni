"use client";
import {
  createContext,
  useContext,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useReducedMotion } from "motion/react";
import { appearanceVariables, resolveAppearance, type Appearance, type ThemeConfiguration } from "./appearance.js";
export type Theme = "system" | "light" | "dark";
export type Density = "comfortable" | "compact";
export type MotionPreference = "system" | "reduced";
export type Locale = "zh-CN" | "en";
const defaultContext: { portal: HTMLElement | null; locale: Locale; density: Density; motion: MotionPreference; appearance: Appearance; theme: Theme; accent: string; onThemeConfigurationChange?: (configuration: ThemeConfiguration) => void; onAppearanceChange?: (appearance: Appearance) => void } = {
  portal: null,
  theme: "system",
  accent: "#3978f6",
  locale: "zh-CN",
  density: "comfortable",
  motion: "system",
  appearance: resolveAppearance(),
};
const Context = createContext(defaultContext);
export function useUi() {
  return useContext(Context);
}
export interface UiProviderProps {
  children: ReactNode;
  theme?: Theme;
  accent?: string;
  onThemeConfigurationChange?: (configuration: ThemeConfiguration) => void;
  density?: Density;
  motion?: MotionPreference;
  locale?: Locale;
  className?: string;
  style?: CSSProperties;
  appearance?: Partial<Appearance>;
  onAppearanceChange?: (appearance: Appearance) => void;
}
/** Portals stay inside this scope: theme tokens never depend on document.body. */
export function UiProvider({
  children,
  theme: themeProp,
  accent: accentProp,
  onThemeConfigurationChange,
  density,
  motion,
  locale: localeProp,
  className = "",
  style,
  appearance: configuration,
  onAppearanceChange,
}: UiProviderProps) {
  const parent = useContext(Context);
  const locale = localeProp ?? parent.locale;
  const theme = themeProp ?? parent.theme;
  const accent = accentProp ?? parent.accent;
  const changeTheme = onThemeConfigurationChange ?? parent.onThemeConfigurationChange;
  const appearance = resolveAppearance(configuration ?? parent.appearance);
  const changeAppearance = onAppearanceChange ?? parent.onAppearanceChange;
  const effectiveDensity = density ?? configuration?.density ?? parent.density;
  const effectiveMotion = motion ?? configuration?.motion ?? parent.motion;
  const [portal, setPortal] = useState<HTMLDivElement | null>(null);
  const variables = appearanceVariables(appearance);
  const scopedVariables = configuration || parent === defaultContext
    ? variables
    : Object.fromEntries([...Object.keys(variables), "--mu-muted", "--mu-success", "--mu-danger"].map(key => [key, "inherit"]));
  return (
    <Context.Provider value={{ portal, theme, accent, onThemeConfigurationChange: changeTheme, locale, density: effectiveDensity, motion: effectiveMotion, appearance, onAppearanceChange: changeAppearance }}>
      <div
        ref={setPortal}
        className={`mu-scope ${className}`}
        data-theme={theme}
        data-density={effectiveDensity}
        data-motion={effectiveMotion}
        data-layout={appearance.layout}
        data-execution-style={appearance.execution}
        data-message-style={appearance.messageStyle}
        lang={locale}
        style={{ ...scopedVariables, "--mu-accent": accent, ...style } as unknown as CSSProperties}
      >
        {children}
      </div>
    </Context.Provider>
  );
}
export function useLabel() {
  const { locale } = useUi();
  return (zh: string, en: string) => (locale === "en" ? en : zh);
}
export function cx(...values: (string | false | undefined)[]) {
  return values.filter(Boolean).join(" ");
}

export function useUiReducedMotion() {
  const system = useReducedMotion();
  return useUi().motion === "reduced" || Boolean(system);
}

/** Playback speed scales time; intensity scales decorative movement, never layout size. */
export function useUiMotion() {
  const reduced = useUiReducedMotion();
  const { motionSpeed: speed, motionIntensity: intensity } = useUi().appearance;
  return {
    reduced, speed, intensity,
    duration: (seconds: number) => reduced ? 0 : seconds / speed,
    offset: (pixels: number) => reduced ? 0 : pixels * intensity,
    spring: (stiffness: number, damping: number, mass: number) => reduced ? { duration: 0 } : { type: "spring" as const, stiffness, damping: damping / speed, mass: mass / (speed * speed) },
  };
}
