"use client";
import { OverlayHostContext } from "./overlay-context.js";
import {
  createContext,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  appearanceVariables,
  resolveAppearance,
  type Appearance,
  type ThemeConfiguration,
} from "./appearance.js";
export type Theme = "system" | "light" | "dark";
export type Density = "comfortable" | "compact";
export type MotionPreference = "system" | "reduced";
export type Locale = "zh-CN" | "en";
const defaultContext: {
  portal: HTMLElement | null;
  externalPortal: boolean;
  locale: Locale;
  density: Density;
  motion: MotionPreference;
  appearance: Appearance;
  theme: Theme;
  accent: string;
  onThemeConfigurationChange?: (configuration: ThemeConfiguration) => void;
  onAppearanceChange?: (appearance: Appearance) => void;
} = {
  portal: null,
  externalPortal: false,
  theme: "system",
  accent: "#4141fd",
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
  /** Preserve an enclosing host palette in isolated overlay React roots. */
  inheritTheme?: boolean;
  /** Trusted host overlay container; theme and density stay scoped to this provider. */
  portalContainer?: HTMLElement | undefined;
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
/** Portal theme scopes stay inside the owning modal or explicit native host. */
export function UiProvider({
  children,
  inheritTheme = false,
  portalContainer,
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
  const inheritedHost = useContext(OverlayHostContext);
  const portalHost = portalContainer ?? inheritedHost ?? undefined;
  const locale = localeProp ?? parent.locale;
  const theme = themeProp ?? parent.theme;
  const accent = accentProp ?? parent.accent;
  const changeTheme =
    onThemeConfigurationChange ?? parent.onThemeConfigurationChange;
  const appearance = useMemo(
    () => configuration ? resolveAppearance(configuration) : parent.appearance,
    [configuration, parent.appearance],
  );
  const changeAppearance = onAppearanceChange ?? parent.onAppearanceChange;
  const effectiveDensity = density ?? configuration?.density ?? parent.density;
  const effectiveMotion = motion ?? configuration?.motion ?? parent.motion;
  const [portal, setPortal] = useState<HTMLDivElement | null>(null);
  const variables = useMemo(() => appearanceVariables(appearance), [appearance]);
  const scopedVariables =
    !inheritTheme && (configuration || parent === defaultContext)
      ? variables
      : Object.fromEntries(
          [
            ...Object.keys(variables),
            "--yomni-muted",
            "--yomni-success",
            "--yomni-danger",
          ].map((key) => [key, "inherit"]),
        );
  const value = useMemo(() => ({
    portal,
    externalPortal: !!portalHost,
    theme,
    accent,
    onThemeConfigurationChange: changeTheme,
    locale,
    density: effectiveDensity,
    motion: effectiveMotion,
    appearance,
    onAppearanceChange: changeAppearance,
  }), [
    portal, portalHost, theme, accent, changeTheme, locale, effectiveDensity,
    effectiveMotion, appearance, changeAppearance,
  ]);
  return (
    <Context.Provider value={value}>
      <div
        ref={portalHost ? undefined : setPortal}
        className={`yomni-scope ${className}`}
        data-theme={theme}
        data-density={effectiveDensity}
        data-motion={effectiveMotion}
        data-layout={appearance.layout}
        data-execution-style={appearance.execution}
        data-message-style={appearance.messageStyle}
        lang={locale}
        style={
          {
            ...scopedVariables,
            "--yomni-accent": inheritTheme ? "inherit" : accent,
            ...(inheritTheme ? { colorScheme: "inherit" } : {}),
            ...style,
          } as unknown as CSSProperties
        }
      >
        {children}
      </div>
      {portalHost &&
        createPortal(
          <div
            ref={setPortal}
            className={`yomni-scope ${className}`}
            data-ui-portal=""
            data-theme={theme}
            data-density={effectiveDensity}
            data-motion={effectiveMotion}
            data-layout={appearance.layout}
            data-execution-style={appearance.execution}
            data-message-style={appearance.messageStyle}
            lang={locale}
            style={
              {
                ...scopedVariables,
                "--yomni-accent": inheritTheme ? "inherit" : accent,
                ...(inheritTheme ? { colorScheme: "inherit" } : {}),
                ...Object.fromEntries(
                  Object.entries(style ?? {}).filter(([key]) =>
                    key.startsWith("--"),
                  ),
                ),
                display: "contents",
                pointerEvents: "auto",
              } as unknown as CSSProperties
            }
          />,
          portalHost,
        )}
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

const motionQuery =
  typeof window !== "undefined"
    ? window.matchMedia?.("(prefers-reduced-motion: reduce)")
    : undefined;
function subscribeMotion(notify: () => void) {
  motionQuery?.addEventListener("change", notify);
  return () => motionQuery?.removeEventListener("change", notify);
}
const reducedBySystem = () => motionQuery?.matches ?? false;

export function useUiReducedMotion() {
  const system = useSyncExternalStore(
    subscribeMotion,
    reducedBySystem,
    () => false,
  );
  return useUi().motion === "reduced" || system;
}

/** Playback speed scales time; intensity scales decorative movement, never layout size. */
export function useUiMotion() {
  const reduced = useUiReducedMotion();
  const { motionSpeed: speed, motionIntensity: intensity } = useUi().appearance;
  return {
    reduced,
    speed,
    intensity,
    duration: (seconds: number) => (reduced ? 0 : seconds / speed),
    offset: (pixels: number) => (reduced ? 0 : pixels * intensity),
    spring: (stiffness: number, damping: number, mass: number) =>
      reduced
        ? { duration: 0 }
        : {
            type: "spring" as const,
            stiffness,
            damping: damping / speed,
            mass: mass / (speed * speed),
          },
  };
}

export { readUiThemeTokens } from "./ui-theme-snapshot.js";
