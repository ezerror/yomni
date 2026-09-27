import { AppearanceSettings, TypographySettings, ColorPicker, Tabs, TabsList, TabsTrigger, type Density, type Locale, type Theme } from "@modera/ui";
import { Form, FormItem, SettingsColumns, SettingsPage, SettingsPanel } from "@modera/ui/settings";
import ThemeExecutionPreview from "./ThemeExecutionPreview";
import ChatAppSample from "./ChatAppSample";

interface ThemeSampleProps {
  locale: Locale;
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
  panelVariant: "card" | "preferences";
  tabsVariant: "pill" | "segment" | "underline";
  density: Density;
  onDensityChange: (density: Density) => void;
  accent: string;
  onAccentChange: (color: string) => void;
}

export default function ThemeSample({ locale, theme, onThemeChange, panelVariant, tabsVariant, density, onDensityChange, accent, onAccentChange }: ThemeSampleProps) {
  const t = (zh: string, en: string) => locale === "en" ? en : zh;

  return <div className="sample-surface"><SettingsPage title={t("主题设置", "Theme settings")} description={t("调整外观、字体和阅读密度。", "Adjust appearance, type and reading density.")}>
    <SettingsColumns columns={2}>
      <AppearanceSettings />
      <SettingsPanel title={t("显示", "Display")} variant={panelVariant}>
        <Form columns={1}><FormItem variant={"inline"} span={1} label={t("颜色模式", "Color mode")} description={t("明暗随环境切换，也可固定偏好。", "Follow the system appearance or choose a fixed mode.")}>
          <div ><Tabs variant={tabsVariant} value={theme} onValueChange={(value) => onThemeChange(value as Theme)}><TabsList aria-label={t("颜色模式", "Color mode")}><TabsTrigger value="system">{t("跟随系统", "System")}</TabsTrigger><TabsTrigger value="light">{t("浅色", "Light")}</TabsTrigger><TabsTrigger value="dark">{t("深色", "Dark")}</TabsTrigger></TabsList></Tabs></div>
        </FormItem>
        <FormItem variant="inline" label={t("主题色", "Accent color")} description={t("用于侧边栏、按钮和选中状态。", "Used for the sidebar, buttons and selection.")}><ColorPicker label={t("主题色", "Accent color")} value={accent} onChange={onAccentChange} /></FormItem>
        <FormItem variant="inline" label={t("界面密度", "Interface density")} description={t("调整设置行的间距。", "Adjust spacing between settings rows.")}>
          <div ><Tabs variant={tabsVariant} value={density} onValueChange={(value) => onDensityChange(value as Density)}><TabsList aria-label={t("界面密度", "Interface density")}><TabsTrigger value="comfortable">{t("舒适", "Comfortable")}</TabsTrigger><TabsTrigger value="compact">{t("紧凑", "Compact")}</TabsTrigger></TabsList></Tabs></div>
        </FormItem></Form>
      </SettingsPanel>
      <TypographySettings />
      <ThemeExecutionPreview locale={locale} />
    </SettingsColumns>
    <SettingsPanel title={t("聊天布局预览", "Chat layout preview")} description={t("与 ChatApp 示例使用同一实现，可直接查看侧栏、消息和输入框的主题效果。", "The same ChatApp example, showing the themed sidebar, messages and composer.")}><ChatAppSample locale={locale} /></SettingsPanel>
  </SettingsPage></div>;
}
