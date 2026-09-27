import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ThemePreview } from "./ThemePreview";
import { AppearanceSettings, TypographySettings, Button, ColorPicker, Tabs, TabsList, TabsTrigger } from "@modera/ui";
import {
  Form,
  FormItem,
  SettingsColumns,
  SettingsPage,
  SettingsPanel,
} from "@modera/ui/settings";
import {
  defaultThemePreferences,
  readThemePreferences,
  saveThemePreferences,
  type ThemePreferences,
  THEME_CHANGE_EVENT,
} from "../../app/theme";

export function ThemeSettings(): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const [preferences, setPreferences] = useState(readThemePreferences);
  useEffect(() => {
    const update = () => setPreferences(readThemePreferences());
    window.addEventListener(THEME_CHANGE_EVENT, update);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, update);
  }, []);
  const label = (cn: string, en: string) =>
    i18n.language.startsWith("zh") ? cn : en;
  const update = <K extends keyof ThemePreferences>(
    key: K,
    value: ThemePreferences[K],
  ) => {
    const next = { ...preferences, [key]: value };
    setPreferences(next);
    saveThemePreferences(next);
  };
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
        <SettingsPanel title={label("显示", "Display")} variant="preferences">
          <Form>
            <FormItem
              variant="inline"
              label={label("颜色模式", "Color mode")}
              description={label(
                "明暗随环境切换，也可固定偏好。",
                "Follow the system appearance or choose a fixed mode.",
              )}
            >
              <Tabs
                variant="segment"
                value={preferences.mode}
                onValueChange={(value) =>
                  update("mode", value as ThemePreferences["mode"])
                }
              >
                <TabsList aria-label={label("颜色模式", "Color mode")}>
                  <TabsTrigger value="system">
                    {t("theme.mode.system")}
                  </TabsTrigger>
                  <TabsTrigger value="light">
                    {t("theme.mode.light")}
                  </TabsTrigger>
                  <TabsTrigger value="dark">{t("theme.mode.dark")}</TabsTrigger>
                </TabsList>
              </Tabs>
            </FormItem>
            <FormItem variant="inline" label={label("主题色", "Accent color")} description={label("用于侧边栏、按钮和选中状态。", "Used for the sidebar, buttons and selection.")}>
              <ColorPicker label={label("主题色", "Accent color")} value={preferences.accent} onChange={(color) => update("accent", color)} />
            </FormItem>
          </Form>
        </SettingsPanel>
        <AppearanceSettings />
        <TypographySettings />
      </SettingsColumns>
      <ThemePreview />
    </SettingsPage>
  );
}
