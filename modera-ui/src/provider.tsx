"use client";
import {
  createContext,
  useContext,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
export type Theme = "system" | "light" | "dark";
export type Density = "comfortable" | "compact";
export type MotionPreference = "system" | "reduced";
export type Locale = "zh-CN" | "en";
const Context = createContext<{ portal: HTMLElement | null; locale: Locale }>({
  portal: null,
  locale: "zh-CN",
});
export function useUi() {
  return useContext(Context);
}
export interface UiProviderProps {
  children: ReactNode;
  theme?: Theme;
  density?: Density;
  motion?: MotionPreference;
  locale?: Locale;
  className?: string;
  style?: CSSProperties;
}
/** Portals stay inside this scope: theme tokens never depend on document.body. */
export function UiProvider({
  children,
  theme = "system",
  density = "comfortable",
  motion = "system",
  locale = "zh-CN",
  className = "",
  style,
}: UiProviderProps) {
  const [portal, setPortal] = useState<HTMLDivElement | null>(null);
  return (
    <Context.Provider value={{ portal, locale }}>
      <div
        ref={setPortal}
        className={`mu-scope ${className}`}
        data-theme={theme}
        data-density={density}
        data-motion={motion}
        lang={locale}
        style={style}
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
