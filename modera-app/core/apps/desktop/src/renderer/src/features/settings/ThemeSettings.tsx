import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AppearanceSettings,
  TypographySettings,
  Button,
  ColorPicker,
  Input,
  Tabs,
  TabsList,
  TabsTrigger,
} from "@modera/ui";
import {
  SettingsColumns,
  SettingsDisclosure,
  SettingsPage,
  SettingsPanel,
} from "@modera/ui/settings";
import { ThemePreview } from "./ThemePreview";
import {
  defaultThemePreferences,
  isAvailableThemePlugin,
  pluginThemeSnapshot,
  readThemePreferences,
  resolvedThemeMode,
  saveThemePreferences,
  selectedThemeId,
  THEME_CHANGE_EVENT,
  type ThemePreferences,
} from "../../app/theme";
import { PROJECT_CHANGE_EVENT } from "../../app/project-events";
import "./theme-settings.css";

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
    id: "neutral",
    name: "白灰",
    light: true,
    dark: true,
    swatches: [
      "#667085",
      "#ffffff",
      "#18191b",
      "#f5f5f6",
      "#222326",
      "#25262b",
      "#ececef",
      "#667085",
    ],
    source: "built-in",
  },
  {
    id: "modera",
    name: "Modera",
    light: true,
    dark: true,
    swatches: [
      "#3978f6",
      "#ffffff",
      "#17191d",
      "#ffffff",
      "#20232a",
      "#191b20",
      "#ecedf0",
      "#3978f6",
    ],
    source: "built-in",
  },
  {
    id: "codex",
    name: "Codex",
    light: true,
    dark: true,
    swatches: [
      "#10a37f",
      "#ffffff",
      "#171717",
      "#f7f7f7",
      "#212121",
      "#202123",
      "#ececec",
      "#10a37f",
    ],
    source: "built-in",
  },
  {
    id: "compact",
    name: "石墨紧凑",
    light: true,
    dark: true,
    swatches: [
      "#7c6cf2",
      "#f7f8fa",
      "#15171b",
      "#ffffff",
      "#1d2026",
      "#20242b",
      "#eef0f4",
      "#7c6cf2",
    ],
    source: "built-in",
  },
  {
    id: "soft",
    name: "暖色柔和",
    light: true,
    dark: true,
    swatches: [
      "#d16f4d",
      "#fffaf7",
      "#1d1917",
      "#faf1eb",
      "#27211e",
      "#302722",
      "#f3ebe6",
      "#d16f4d",
    ],
    source: "built-in",
  },
];

export function ThemeSettings(): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const label = (cn: string, en: string) =>
    i18n.language.startsWith("zh") ? cn : en;
  const [preferences, setPreferences] = useState(readThemePreferences);
  const [plugins, setPlugins] = useState<ThemeEntry[]>([]);
  const [catalogReady, setCatalogReady] = useState(false);
  const [editingMode, setEditingMode] = useState<"light" | "dark">(() =>
    resolvedThemeMode(readThemePreferences().mode),
  );
  useEffect(() => {
    const refresh = () => setPreferences(readThemePreferences());
    window.addEventListener(THEME_CHANGE_EVENT, refresh);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, refresh);
  }, []);
  useEffect(() => {
    let active = true;
    const refresh = () =>
      void window.modera.projects
        .list()
        .then((project) => window.modera.plugins.list(project.activeId))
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
    const unsubscribe = window.modera.plugins.onUiChanged(refresh);
    window.addEventListener(PROJECT_CHANGE_EVENT, refresh);
    return () => {
      active = false;
      unsubscribe();
      window.removeEventListener(PROJECT_CHANGE_EVENT, refresh);
    };
  }, []);
  const update = (patch: Partial<ThemePreferences>) => {
    const next = { ...readThemePreferences(), ...patch };
    setPreferences(next);
    saveThemePreferences(next);
  };
  const choose = (mode: "light" | "dark", id: string) => {
    update({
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
  };
  const catalog = [...builtins, ...plugins];
  const selected = selectedThemeId(preferences, editingMode);
  const selectedAvailable = catalog.some(
    (item) => item.id === selected && item[editingMode],
  );
  const custom =
    editingMode === "light"
      ? !!(
          preferences.lightAppearance ||
          preferences.lightAccent ||
          preferences.lightRadiusOverride !== undefined
        )
      : !!(
          preferences.darkAppearance ||
          preferences.darkAccent ||
          preferences.darkRadiusOverride !== undefined
        );
  const activeMode = resolvedThemeMode(preferences.mode);
  const accent = pluginThemeSnapshot(preferences).accent;
  return (
    <SettingsPage
      title={t("theme.title")}
      description={t("theme.description")}
      actions={
        <Button
          variant="outline"
          size="small"
          onClick={() => {
            setPreferences(defaultThemePreferences);
            saveThemePreferences(defaultThemePreferences);
          }}
        >
          {t("theme.reset")}
        </Button>
      }
    >
      <SettingsColumns columns={1} className="theme-settings-stack">
        <SettingsPanel
          title={label("显示模式", "Display mode")}
          variant="preferences"
        >
          <p className="theme-settings-hint">
            {label(
              "跟随系统时，自动使用你分别选定的浅色与深色主题。",
              "System mode automatically uses your separately chosen light and dark themes.",
            )}
          </p>
          <Tabs
            variant="segment"
            value={preferences.mode}
            onValueChange={(value) => {
              const mode = value as ThemePreferences["mode"];
              update({ mode });
              if (mode !== "system") setEditingMode(mode);
            }}
          >
            <TabsList aria-label={label("显示模式", "Display mode")}>
              <TabsTrigger value="system">{t("theme.mode.system")}</TabsTrigger>
              <TabsTrigger value="light">{t("theme.mode.light")}</TabsTrigger>
              <TabsTrigger value="dark">{t("theme.mode.dark")}</TabsTrigger>
            </TabsList>
          </Tabs>
        </SettingsPanel>
        <SettingsPanel
          title={label("主题搭配", "Theme pairing")}
          description={label(
            "内置与插件主题统一选择，浅色和深色分别保存。",
            "Choose built-in and plugin themes together; light and dark are saved separately.",
          )}
        >
          <div
            className="theme-mode-tabs"
            role="group"
            aria-label={label("选择要配置的主题", "Choose theme to configure")}
          >
            <button
              type="button"
              aria-pressed={editingMode === "light"}
              onClick={() => setEditingMode("light")}
            >
              {label("浅色主题", "Light theme")}
            </button>
            <button
              type="button"
              aria-pressed={editingMode === "dark"}
              onClick={() => setEditingMode("dark")}
            >
              {label("深色主题", "Dark theme")}
            </button>
          </div>
          {catalogReady && !selectedAvailable && (
            <p className="theme-settings-fallback" role="status">
              {label(
                "所选插件主题当前不可用，已临时使用 Modera；重新启用后会恢复。",
                "The selected plugin theme is unavailable. Modera is active until it returns.",
              )}
            </p>
          )}
          <div
            className="theme-card-grid"
            role="group"
            aria-label={
              editingMode === "light"
                ? label("浅色主题", "Light themes")
                : label("深色主题", "Dark themes")
            }
          >
            {catalog
              .filter((item) => item[editingMode])
              .map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="theme-card"
                  aria-pressed={selected === item.id}
                  onClick={() => choose(editingMode, item.id)}
                >
                  <span
                    className="theme-card-preview"
                    data-mode={editingMode}
                    style={{
                      background:
                        editingMode === "light"
                          ? item.swatches[1]
                          : item.swatches[2],
                      color:
                        editingMode === "light"
                          ? item.swatches[5]
                          : item.swatches[6],
                    }}
                  >
                    <i
                      style={{
                        background:
                          editingMode === "light"
                            ? item.swatches[0]
                            : item.swatches[7],
                      }}
                    />
                    <span
                      style={{
                        background:
                          editingMode === "light"
                            ? item.swatches[3]
                            : item.swatches[4],
                      }}
                    />
                    <span
                      style={{
                        background:
                          editingMode === "light"
                            ? item.swatches[3]
                            : item.swatches[4],
                      }}
                    />
                  </span>
                  <span className="theme-card-name">
                    {item.source === "built-in"
                      ? ((
                          {
                            neutral: label("白灰", "White gray"),
                            compact: label("石墨紧凑", "Graphite"),
                            soft: label("暖色柔和", "Warm soft"),
                          } as Record<string, string>
                        )[item.id] ?? item.name)
                      : item.name}
                  </span>
                  <small>
                    {item.source === "plugin"
                      ? label("插件", "Plugin")
                      : label("内置", "Built-in")}
                  </small>
                </button>
              ))}
          </div>
        </SettingsPanel>
        <SettingsDisclosure
          title={label(
            `高级设置${custom ? " · 已自定义" : ""}`,
            `Advanced settings${custom ? " · Customized" : ""}`,
          )}
          description={label(
            "色彩、组件、布局、排版与动态效果",
            "Colors, components, layout, typography and motion",
          )}
        >
          <p className="theme-settings-hint">
            {label(
              `当前修改${activeMode === "light" ? "浅色" : "深色"}主题。切换显示模式后可修改另一套。`,
              `Editing the active ${activeMode} theme. Change display mode to edit the other.`,
            )}
          </p>
          <div className="theme-advanced-row">
            <span>{label("主题色", "Accent color")}</span>
            <ColorPicker
              label={label("主题色", "Accent color")}
              value={accent}
              onChange={(value) =>
                update(
                  activeMode === "light"
                    ? { lightAccent: value }
                    : { darkAccent: value },
                )
              }
            />
            <Button
              variant="quiet"
              size="small"
              onClick={() =>
                update(
                  activeMode === "light"
                    ? { lightAccent: undefined }
                    : { darkAccent: undefined },
                )
              }
            >
              {label("使用主题默认值", "Use theme default")}
            </Button>
          </div>
          {selectedThemeId(preferences, activeMode).startsWith("plugin:") && (
            <div className="theme-advanced-row">
              <Input
                label={label("主题圆角", "Theme radius")}
                type="number"
                min={0}
                max={24}
                unit="px"
                value={
                  pluginThemeSnapshot(preferences).components?.radius ?? 10
                }
                onChange={(raw) => {
                  if (raw !== "")
                    update(
                      activeMode === "light"
                        ? {
                            lightRadiusOverride: Math.max(
                              0,
                              Math.min(24, Number(raw)),
                            ),
                          }
                        : {
                            darkRadiusOverride: Math.max(
                              0,
                              Math.min(24, Number(raw)),
                            ),
                          },
                    );
                }}
              />
              <Button
                variant="quiet"
                size="small"
                onClick={() =>
                  update(
                    activeMode === "light"
                      ? { lightRadiusOverride: undefined }
                      : { darkRadiusOverride: undefined },
                  )
                }
              >
                {label("使用主题默认值", "Use theme default")}
              </Button>
            </div>
          )}
          <AppearanceSettings showPresets={false} />
          <TypographySettings />
          <Button
            variant="outline"
            size="small"
            onClick={() =>
              update(
                activeMode === "light"
                  ? {
                      lightAppearance: undefined,
                      lightAccent: undefined,
                      lightRadiusOverride: undefined,
                    }
                  : {
                      darkAppearance: undefined,
                      darkAccent: undefined,
                      darkRadiusOverride: undefined,
                    },
              )
            }
          >
            {label("重置当前主题微调", "Reset current theme overrides")}
          </Button>
        </SettingsDisclosure>
        <SettingsDisclosure title={label("效果预览", "Preview")}>
          <ThemePreview />
        </SettingsDisclosure>
      </SettingsColumns>
    </SettingsPage>
  );
}
