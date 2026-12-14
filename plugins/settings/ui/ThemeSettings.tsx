import {useThemeSweep} from "@yomni/ui";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";

import { observePluginChanges } from "@yomni/plugin-sdk/application-clients";
import { readPluginCatalog } from "./catalog";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { TypographySettings } from "@yomni/ui/appearance-settings";
import { Button, Select } from "@yomni/ui/primitives";
import { ColorPicker } from "@yomni/ui/color-picker";
import {
  Form,
  FormItem,
  SettingsColumns,
  SettingsPage,
  SettingsPanel,
} from "@yomni/ui/settings";
import {
  defaultThemePreferences,
  welcomeBackgrounds,
  isAvailableThemePlugin,
  pluginThemeSnapshot,
  themeAppearance,
  themeAccent,
  readThemePreferences,
  resolvedThemeMode,
  saveThemePreferences,
  selectedThemeId,
  THEME_CHANGE_EVENT,
  type ThemePreferences,
} from "@yomni/ui-runtime/theme";

import "./theme-settings.css";
import { codexThemePresets } from "@yomni/ui-runtime/theme";

type ThemeEntry = {
  id: string;
  name: string;
  light: boolean;
  dark: boolean;
  swatches: readonly string[];
  source: "built-in" | "plugin";
};
const builtins: ThemeEntry[] = [
  {
    id: "yomni",
    name: "Yomni",
    light: true,
    dark: true,
    swatches: [
      "#4141fd",
      "#ffffff",
      "#17191d",
      "#ffffff",
      "#20232a",
      "#191b20",
      "#ecedf0",
      "#4141fd",
    ],
    source: "built-in",
  },
  {
    id: "warm-ink",
    name: "暖墨",
    light: true,
    dark: true,
    swatches: [
      "#c4492d",
      "#faf6ee",
      "#201c19",
      "#f2e9db",
      "#2a2420",
      "#35271f",
      "#f4e6d5",
      "#c4492d",
    ],
    source: "built-in",
  },
];

export function ThemeSettings(): React.JSX.Element {
  const platform = useApplicationPlatform();
  const { t, i18n } = useTranslation("core");
  const label = (cn: string, en: string) =>
    i18n.language.startsWith("zh") ? cn : en;
  const [preferences, setPreferences] = useState(readThemePreferences);
  const [plugins, setPlugins] = useState<ThemeEntry[]>([]);
  const [catalogReady, setCatalogReady] = useState(false);
  useEffect(() => {
    const refresh = () => setPreferences(readThemePreferences());
    window.addEventListener(THEME_CHANGE_EVENT, refresh);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, refresh);
  }, []);
  useEffect(() => {
    let active = true;
    const refresh = () =>
      void readPluginCatalog(platform, null)
        .then(({ plugins: found }) => {
          if (!active) return;
          setPlugins(
            found.filter(isAvailableThemePlugin).map((item) => ({
              id: `plugin:${item.manifest.id}`,
              name: item.manifest.name,
              light: !!item.manifest.theme?.light,
              dark: !!item.manifest.theme?.dark,
              source: "plugin" as const,
              swatches: [
                item.manifest.theme?.light?.accent ?? "#3978f6",
                item.manifest.theme?.light?.page ?? "#ffffff",
                item.manifest.theme?.dark?.page ?? "#17191d",
                item.manifest.theme?.light?.card ?? "#ffffff",
                item.manifest.theme?.dark?.card ?? "#20232a",
                item.manifest.theme?.light?.ink ?? "#191b20",
                item.manifest.theme?.dark?.ink ?? "#ecedf0",
                item.manifest.theme?.dark?.accent ?? "#3978f6",
              ],
            })),
          );
          setCatalogReady(true);
        })
        .catch(() => {
          if (active) {
            setPlugins([]);
            setCatalogReady(true);
          }
        });
    refresh();
    const unsubscribe = observePluginChanges(refresh, platform);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  const sweep=useThemeSweep();
  const update = (patch: Partial<ThemePreferences>) => {
    const next = { ...readThemePreferences(), ...patch };
    setPreferences(next);
    saveThemePreferences(next, platform);
  };
  const choose = (mode: "light" | "dark", id: string) => {
    const change = () => update({
      ...(mode === "light"
        ? {
            lightThemeId: id,
            lightAppearance: undefined,
            lightAccent: undefined,
            lightRadiusOverride: undefined,
          }
        : {
            darkThemeId: id,
            darkAppearance: undefined,
            darkAccent: undefined,
            darkRadiusOverride: undefined,
          }),
    });
    if (mode===resolvedThemeMode(preferences.mode)) sweep(change); else change();
  };
  const catalog: ThemeEntry[] = [
    ...builtins.map((entry) =>
      entry.id === "warm-ink"
        ? { ...entry, name: label("暖墨", "Warm Ink") }
        : entry,
    ),
    ...Object.entries(codexThemePresets).map(([id, preset]) => ({
      id: `codex:${id}`,
      name: preset.label,
      light: !!preset.light,
      dark: !!preset.dark,
      swatches: [
        preset.light?.accent ?? preset.dark!.accent,
        preset.light?.surface ?? preset.dark!.surface,
        preset.dark?.surface ?? preset.light!.surface,
        preset.light?.surface ?? preset.dark!.surface,
        preset.dark?.surface ?? preset.light!.surface,
        preset.light?.ink ?? preset.dark!.ink,
        preset.dark?.ink ?? preset.light!.ink,
        preset.dark?.accent ?? preset.light!.accent,
      ],
      source: "built-in" as const,
    })),
    ...plugins,
  ];
  const activeMode = resolvedThemeMode(preferences.mode);
  const accent = pluginThemeSnapshot(preferences).accent;
  const appearance = themeAppearance(preferences);
  const colors = pluginThemeSnapshot(preferences).colors;
  const hasColorChanges =
    Object.keys(
      (activeMode === "light"
        ? preferences.lightAppearance
        : preferences.darkAppearance
      )?.colors ?? {},
    ).length > 0 ||
    (activeMode === "light"
      ? preferences.lightAccent !== undefined
      : preferences.darkAccent !== undefined);
  const updateColor = (
    key: "background" | "surface" | "text",
    value: string,
  ) => {
    const next = {
      ...appearance,
      colors: { ...appearance.colors, [key]: value },
    };
    update(
      activeMode === "light"
        ? { lightAppearance: next }
        : { darkAppearance: next },
    );
  };
  return (
    <SettingsPage
      title={t("theme.title")}
      actions={
        <Button
          variant="outline"
          size="small"
          onClick={() => {
            setPreferences(defaultThemePreferences);
            saveThemePreferences(defaultThemePreferences, platform);
          }}
        >
          {t("theme.reset")}
        </Button>
      }
    >
      <SettingsColumns columns={1} className="theme-settings-stack">
        <SettingsPanel title={label("主题", "Theme")} variant="preferences">
          <Form>
            <FormItem variant="inline" label={label("显示模式", "Mode")}>
              <Select
                label={label("显示模式", "Mode")}
                width="compact"
                value={preferences.mode}
                options={[
                  { value: "system", label: t("theme.mode.system") },
                  { value: "light", label: t("theme.mode.light") },
                  { value: "dark", label: t("theme.mode.dark") },
                ]}
                onValueChange={(value) =>
                  sweep(()=>update({ mode: value as ThemePreferences["mode"] }))
                }
              />
            </FormItem>
            {(["light", "dark"] as const).map((mode) => {
              const selected = selectedThemeId(preferences, mode);
              const available = catalog.filter((item) => item[mode]);
              const unavailable =
                catalogReady && !available.some((item) => item.id === selected);
              const name =
                mode === "light"
                  ? label("浅色主题", "Light theme")
                  : label("深色主题", "Dark theme");
              return (
                <FormItem
                  key={mode}
                  variant="inline"
                  label={name}
                  {...(unavailable
                    ? {
                        description: label(
                          "所选主题暂不可用，恢复可用后会自动启用。",
                          "The selected theme will resume when it becomes available.",
                        ),
                      }
                    : {})}
                >
                  <Select
                    label={name}
                    width="compact"
                    value={selected}
                    options={[
                      ...(unavailable
                        ? [
                            {
                              value: selected,
                              label: label("主题暂不可用", "Theme unavailable"),
                              disabled: true,
                            },
                          ]
                        : []),
                      ...available.map((item) => ({
                        value: item.id,
                        label: item.name,
                        ...(item.source === "plugin"
                          ? { description: label("插件", "Plugin") }
                          : {}),
                        icon: (
                          <span
                            className="theme-palette-swatch"
                            aria-hidden="true"
                            style={{
                              background:
                                item.swatches[mode === "light" ? 1 : 2],
                              color: item.swatches[mode === "light" ? 5 : 6],
                            }}
                          >
                            <span className="theme-palette-lines">
                              <i />
                              <i />
                            </span>
                            <i
                              className="theme-palette-accent"
                              style={{
                                background:
                                  item.id === selected &&
                                  item.source === "built-in"
                                    ? themeAccent(preferences, mode)
                                    : item.swatches[mode === "light" ? 0 : 7],
                              }}
                            />
                          </span>
                        ),
                      })),
                    ]}
                    onValueChange={(id) => choose(mode, id)}
                  />
                </FormItem>
              );
            })}
          </Form>
        </SettingsPanel>
        <SettingsPanel
          title={label("颜色", "Colors")}
          variant="preferences"
          className="theme-colors-panel"
          actions={
            hasColorChanges ? (
              <Button
                className="theme-color-reset"
                variant="quiet"
                size="small"
                onClick={() =>
                  update(
                    activeMode === "light"
                      ? {
                          lightAppearance: { ...appearance, colors: {} },
                          lightAccent: undefined,
                        }
                      : {
                          darkAppearance: { ...appearance, colors: {} },
                          darkAccent: undefined,
                        },
                  )
                }
              >
                {label("恢复主题默认颜色", "Reset theme colors")}
              </Button>
            ) : undefined
          }
        >
          <Form>
            <FormItem variant="inline" label={label("强调色", "Accent")}>
              <ColorPicker
                label={label("强调色", "Accent")}
                value={accent}
                onChange={(value) =>
                  update(
                    activeMode === "light"
                      ? { lightAccent: value }
                      : { darkAccent: value },
                  )
                }
              />
            </FormItem>
            <FormItem variant="inline" label={label("背景色", "Background")}>
              <ColorPicker
                label={label("背景色", "Background")}
                value={colors.page ?? "#ffffff"}
                onChange={(value) => updateColor("background", value)}
              />
            </FormItem>
            <FormItem variant="inline" label={label("文字色", "Foreground")}>
              <ColorPicker
                label={label("文字色", "Foreground")}
                value={colors.ink ?? "#191b20"}
                onChange={(value) => updateColor("text", value)}
              />
            </FormItem>
          </Form>
        </SettingsPanel>
        <SettingsPanel
          title={label("背景图片", "Background image")}
          variant="preferences"
        >
          <div
            className="welcome-background-options"
            role="group"
            aria-label={label("背景图片", "Background image")}
          >
            <Button
              variant="quiet"
              className="welcome-background-option"
              aria-pressed={
                (preferences.welcomeBackgroundId ?? "none") === "none"
              }
              onClick={() => update({ welcomeBackgroundId: "none" })}
            >
              <span
                className="welcome-background-preview welcome-background-none"
                aria-hidden="true"
              />
              <span>{label("无背景", "None")}</span>
            </Button>
            {welcomeBackgrounds.map((background) => (
              <Button
                key={background.id}
                variant="quiet"
                className="welcome-background-option"
                aria-pressed={preferences.welcomeBackgroundId === background.id}
                onClick={() => update({ welcomeBackgroundId: background.id })}
              >
                <img
                  className="welcome-background-preview"
                  src={background.image}
                  alt=""
                  loading="lazy"
                />
                <span>{label(background.zh, background.name)}</span>
              </Button>
            ))}
          </div>
        </SettingsPanel>
        <TypographySettings showLineHeight={false} layout="inline" />
      </SettingsColumns>
    </SettingsPage>
  );
}
