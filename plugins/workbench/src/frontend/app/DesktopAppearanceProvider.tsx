import { observePluginChanges } from "@anypal/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@anypal/plugin-sdk/application-react-context";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { UiProvider } from "@anypal/ui/provider";
import "@anypal/ui/styles.css";
import {
  readThemePreferences,
  saveThemePreferences,
  resolveThemePlugin,
  setActiveThemePlugin,
  activeThemeBackground,
  pluginThemeSnapshot,
  themePluginIdFor,
  themeAppearance,
  resolvedThemeMode,
  THEME_CHANGE_EVENT,
} from "@anypal/ui-runtime/theme";
import "./appearance.css";
import "./theme-plugin.css";

export function DesktopAppearanceProvider({
  children,
  overlay = false,
}: {
  children: ReactNode;
  overlay?: boolean;
}) {
  const platform = useApplicationPlatform();
  const [preferences, setPreferences] = useState(readThemePreferences);
  const [, refreshTheme] = useState(0);
  const pluginId = themePluginIdFor(preferences);
  const [loadedPluginId, setLoadedPluginId] = useState<string | undefined>(
    pluginId ? undefined : pluginId,
  );
  const { i18n } = useTranslation();
  useEffect(() => {
    const update = () => setPreferences(readThemePreferences());
    window.addEventListener(THEME_CHANGE_EVENT, update);
    window.addEventListener("storage", update);
    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, update);
      window.removeEventListener("storage", update);
    };
  }, []);
  useEffect(() => {
    let active = true;
    const refresh = () =>
      void resolveThemePlugin(pluginId, platform)
        .then((plugin) => {
          if (!active) return;
          setActiveThemePlugin(plugin);
          refreshTheme((value) => value + 1);
          setLoadedPluginId(pluginId);
        })
        .catch(() => {
          if (!active) return;
          setActiveThemePlugin(null);
          refreshTheme((value) => value + 1);
          setLoadedPluginId(pluginId);
        });
    refresh();
    const unsubscribe = observePluginChanges(refresh, platform);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [pluginId, platform]);
  const theme = pluginThemeSnapshot(preferences);
  // The native titlebar/portals sit outside this provider's DOM scope.
  useEffect(() => {
    document.documentElement.style.setProperty(
      "--mu-chrome-page",
      theme.colors.page ?? "var(--mu-page, var(--surface))",
    );
    document.documentElement.style.setProperty(
      "--mu-chrome-ink",
      theme.colors.ink ?? "var(--mu-ink, var(--text))",
    );
  }, [theme.colors.page, theme.colors.ink]);
  const themeStyle = theme.pluginId
    ? {
        "--mu-page": theme.colors.page,
        "--mu-card": theme.colors.card,
        "--mu-control": theme.colors.control,
        "--mu-ink": theme.colors.ink,
        "--mu-muted": theme.colors.muted,
        "--mu-line": theme.colors.line,
        "--mu-soft": theme.colors.soft,
        "--mu-theme-radius": `${theme.components!.radius}px`,
        "--mu-control-radius": `${theme.components!.radius}px`,
        "--mu-theme-border-width": `${theme.components!.borderWidth}px`,
        "--mu-theme-shadow":
          theme.components!.surface !== "flat"
            ? "0 8px 24px color-mix(in srgb, var(--mu-ink) 14%, transparent)"
            : "none",
        "--mu-theme-sidebar": theme.colors.sidebar,
        "--mu-theme-sidebar-active": theme.colors.sidebarActive,
        "--mu-theme-project": theme.colors.project,
        "--mu-theme-chat-tint": theme.colors.chatTint,
        "--mu-theme-thinking": theme.colors.thinking,
        "--mu-theme-tool": theme.colors.tool,
        "--mu-theme-settings": theme.colors.settings,
        "--mu-theme-chat-image": activeThemeBackground(theme.pluginId)
          ? `url("${activeThemeBackground(theme.pluginId)}")`
          : undefined,
      }
    : {};
  const activeMode = resolvedThemeMode(preferences.mode);
  return (
    <UiProvider
      className={`${overlay ? "desktop-dialog-appearance" : "desktop-appearance"}${theme.pluginId ? " theme-plugin-active" : ""}`}
      theme={preferences.mode}
      locale={i18n.language.startsWith("zh") ? "zh-CN" : "en"}
      accent={theme.accent}
      onThemeConfigurationChange={(configuration) =>
        saveThemePreferences(
          {
            ...readThemePreferences(),
            mode: configuration.mode,
            ...(activeMode === "dark"
              ? {
                  darkAccent: configuration.accent,
                  darkAppearance: configuration.appearance,
                }
              : {
                  lightAccent: configuration.accent,
                  lightAppearance: configuration.appearance,
                }),
          },
          platform,
        )
      }
      appearance={themeAppearance(preferences)}
      onAppearanceChange={(appearance) =>
        saveThemePreferences(
          {
            ...readThemePreferences(),
            ...(activeMode === "dark"
              ? { darkAppearance: appearance }
              : { lightAppearance: appearance }),
          },
          platform,
        )
      }
      style={
        {
          "--mu-accent": theme.accent,
          ...(overlay
            ? {
                "--mu-z-popup": 200,
                position: "fixed",
                inset: 0,
                zIndex: 2147483600,
                pointerEvents: "none",
              }
            : {}),
          ...themeStyle,
          visibility: loadedPluginId !== pluginId ? "hidden" : undefined,
        } as unknown as CSSProperties
      }
    >
      {children}
    </UiProvider>
  );
}
