import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, ColorPicker, Input, Select, Tabs, TabsList, TabsTrigger } from "@modera/ui";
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
} from "../../app/theme";

export function ThemeSettings(): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const [preferences, setPreferences] = useState(readThemePreferences);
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
  const number = (
    key: "uiSize" | "contentSize" | "codeSize" | "lineHeight",
    title: string,
    min: number,
    max: number,
    step = 1,
    unit?: string,
  ) => (
    <FormItem variant="inline" label={title} key={key}>
      <Input
        label={title}
        hideLabel
        type="number"
        value={preferences[key]}
        min={min}
        max={max}
        step={step}
        {...(unit ? { unit } : {})}
        onChange={(raw) => {
          const value = Number(raw);
          if (
            raw !== "" &&
            Number.isFinite(value) &&
            value >= min &&
            value <= max
          )
            update(key, value);
        }}
      />
    </FormItem>
  );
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
      <SettingsColumns columns={2}>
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
        <SettingsPanel
          title={label("字体与排版", "Typography")}
          variant="preferences"
        >
          <Form>
            <FormItem variant="inline" label={t("theme.uiFont")}>
              <Select
                label={t("theme.uiFont")}
                value={preferences.uiFont}
                onValueChange={(value) =>
                  update("uiFont", value as ThemePreferences["uiFont"])
                }
                options={[
                  { value: "system", label: t("theme.font.system") },
                  { value: "noto", label: "Noto Sans SC" },
                  { value: "yahei", label: "Microsoft YaHei UI" },
                ]}
              />
            </FormItem>
            <FormItem variant="inline" label={t("theme.contentFont")}>
              <Select
                label={t("theme.contentFont")}
                value={preferences.contentFont}
                onValueChange={(value) =>
                  update(
                    "contentFont",
                    value as ThemePreferences["contentFont"],
                  )
                }
                options={[
                  { value: "ui", label: t("theme.font.sameAsUi") },
                  { value: "noto", label: "Noto Sans SC" },
                  { value: "yahei", label: "Microsoft YaHei" },
                ]}
              />
            </FormItem>
            <FormItem variant="inline" label={t("theme.codeFont")}>
              <Select
                label={t("theme.codeFont")}
                value={preferences.codeFont}
                onValueChange={(value) =>
                  update("codeFont", value as ThemePreferences["codeFont"])
                }
                options={[
                  { value: "system", label: t("theme.font.systemMono") },
                  { value: "consolas", label: "Consolas" },
                ]}
              />
            </FormItem>
            {number("uiSize", t("theme.uiSize"), 12, 18, 1, "px")}
            {number("contentSize", t("theme.contentSize"), 13, 20, 1, "px")}
            {number("codeSize", t("theme.codeSize"), 10, 18, 1, "px")}
            {number("lineHeight", t("theme.lineHeight"), 1.4, 2, 0.025)}
          </Form>
        </SettingsPanel>
      </SettingsColumns>
    </SettingsPage>
  );
}
