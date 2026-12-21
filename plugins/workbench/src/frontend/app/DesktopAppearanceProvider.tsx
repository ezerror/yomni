import { affectsPluginDeclarations, observePluginChanges } from "@yomni/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { UiProvider } from "@yomni/ui/provider";
import "@yomni/ui/styles.css";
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
} from "@yomni/ui-runtime/theme";
import "./appearance.css";
import "./theme-plugin.css";

// Resolve CJK fallback faces once, outside a surface's first layout. These
// probes inherit the current theme and never read layout or conversation data.
function useIdleTypography(enabled: boolean) {
  useEffect(() => {
    if (!enabled || typeof requestIdleCallback !== "function") return;
    let frame = 0;
    let sample: HTMLDivElement | undefined;
    const idle = requestIdleCallback(() => {
      const scope = document.querySelector(".yomni-scope:not([data-ui-portal])");
      if (!scope) return;
      sample = document.createElement("div");
      sample.inert = true;
      sample.style.cssText = "position:fixed;inset:0 auto auto 0;contain:strict;visibility:hidden;width:200px;height:20px";
      for (const font of [
        "var(--yomni-content-weight) var(--yomni-content-size) var(--yomni-content-font)",
        "600 var(--yomni-content-size) var(--yomni-content-font)",
        "var(--yomni-code-weight) var(--yomni-code-size) var(--yomni-code-font)",
      ]) {
        const text = document.createElement("span");
        text.style.font = font;
        text.textContent = "Aa 中文，。123";
        sample.append(text);
      }
      scope.append(sample);
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => sample?.remove());
      });
    });
    return () => {
      cancelIdleCallback(idle);
      cancelAnimationFrame(frame);
      sample?.remove();
    };
  }, [enabled]);
}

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
  useIdleTypography(!overlay && i18n.language.startsWith("zh") && loadedPluginId === pluginId);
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
    // Content events from unrelated controls must not update the theme
    // provider and invalidate every retained workspace.
    const unsubscribe = pluginId && observePluginChanges(event => {
      if (affectsPluginDeclarations(event) || !event.owner || event.owner === pluginId) refresh();
    }, platform);
    return () => {
      active = false;
      if (unsubscribe) unsubscribe();
    };
  }, [pluginId, platform]);
  const theme = pluginThemeSnapshot(preferences);
  // The native titlebar/portals sit outside this provider's DOM scope.
  useEffect(() => {
    document.documentElement.style.setProperty(
      "--yomni-chrome-page",
      theme.colors.page ?? "var(--yomni-page, var(--surface))",
    );
    document.documentElement.style.setProperty(
      "--yomni-chrome-ink",
      theme.colors.ink ?? "var(--yomni-ink, var(--text))",
    );
  }, [theme.colors.page, theme.colors.ink]);
  const themeStyle = theme.pluginId
    ? {
        "--yomni-page": theme.colors.page,
        "--yomni-card": theme.colors.card,
        "--yomni-control": theme.colors.control,
        "--yomni-ink": theme.colors.ink,
        "--yomni-muted": theme.colors.muted,
        "--yomni-line": theme.colors.line,
        "--yomni-soft": theme.colors.soft,
        "--yomni-theme-radius": `${theme.components!.radius}px`,
        "--yomni-control-radius": `${theme.components!.radius}px`,
        "--yomni-theme-border-width": `${theme.components!.borderWidth}px`,
        "--yomni-theme-shadow":
          theme.components!.surface !== "flat"
            ? "0 8px 24px color-mix(in srgb, var(--yomni-ink) 14%, transparent)"
            : "none",
        "--yomni-theme-sidebar": theme.colors.sidebar,
        "--yomni-theme-sidebar-active": theme.colors.sidebarActive,
        "--yomni-theme-project": theme.colors.project,
        "--yomni-theme-chat-tint": theme.colors.chatTint,
        "--yomni-theme-thinking": theme.colors.thinking,
        "--yomni-theme-tool": theme.colors.tool,
        "--yomni-theme-settings": theme.colors.settings,
        "--yomni-theme-chat-image": activeThemeBackground(theme.pluginId)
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
          "--yomni-accent": theme.accent,
          ...(overlay
            ? {
                "--yomni-z-popup": 200,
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
