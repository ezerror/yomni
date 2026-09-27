import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { UiProvider } from "@modera/ui";
import "@modera/ui/styles.css";
import { readThemePreferences, saveThemePreferences, THEME_CHANGE_EVENT } from "./theme";
import "./appearance.css";

export function DesktopAppearanceProvider({ children }: { children: ReactNode }) {
  const [preferences, setPreferences] = useState(readThemePreferences);
  const { i18n } = useTranslation();
  useEffect(() => {
    const update = () => setPreferences(readThemePreferences());
    window.addEventListener(THEME_CHANGE_EVENT, update);
    window.addEventListener("storage", update);
    return () => { window.removeEventListener(THEME_CHANGE_EVENT, update); window.removeEventListener("storage", update); };
  }, []);
  return <UiProvider className="desktop-appearance" theme={preferences.mode} locale={i18n.language.startsWith("zh") ? "zh-CN" : "en"}
    accent={preferences.accent} onThemeConfigurationChange={configuration => saveThemePreferences({ ...readThemePreferences(), ...configuration })}
    appearance={preferences.appearance} onAppearanceChange={appearance => saveThemePreferences({ ...readThemePreferences(), appearance })}
    style={{ "--mu-accent": preferences.accent } as CSSProperties}>{children}</UiProvider>;
}
