import { useState } from "react";
import { ColorPicker, Input, Tabs, TabsList, TabsTrigger, Select, type Density, type Locale, type Theme } from "@modera/ui";
import { Form, FormItem, SettingsColumns, SettingsPage, SettingsPanel } from "@modera/ui/settings";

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
  const [uiFont, setUiFont] = useState("system");
  const [contentFont, setContentFont] = useState("noto");
  const [codeFont, setCodeFont] = useState("system");

  return <div className="sample-surface"><SettingsPage title={t("主题设置", "Theme settings")} description={t("调整外观、字体和阅读密度。", "Adjust appearance, type and reading density.")}>
    <SettingsColumns columns={2}>
      <SettingsPanel title={t("显示", "Display")} variant={panelVariant}>
        <Form columns={1}><FormItem variant={"inline"} span={1} label={t("颜色模式", "Color mode")} description={t("明暗随环境切换，也可固定偏好。", "Follow the system appearance or choose a fixed mode.")}>
          <div ><Tabs variant={tabsVariant} value={theme} onValueChange={(value) => onThemeChange(value as Theme)}><TabsList aria-label={t("颜色模式", "Color mode")}><TabsTrigger value="system">{t("跟随系统", "System")}</TabsTrigger><TabsTrigger value="light">{t("浅色", "Light")}</TabsTrigger><TabsTrigger value="dark">{t("深色", "Dark")}</TabsTrigger></TabsList></Tabs></div>
        </FormItem>
        <FormItem variant="inline" label={t("主题色", "Accent color")} description={t("用于侧边栏、按钮和选中状态。", "Used for the sidebar, buttons and selection.")}><ColorPicker label={t("主题色", "Accent color")} value={accent} onChange={onAccentChange} /></FormItem>
        <FormItem variant="inline" label={t("界面密度", "Interface density")} description={t("调整设置行的间距。", "Adjust spacing between settings rows.")}>
          <div ><Tabs variant={tabsVariant} value={density} onValueChange={(value) => onDensityChange(value as Density)}><TabsList aria-label={t("界面密度", "Interface density")}><TabsTrigger value="comfortable">{t("舒适", "Comfortable")}</TabsTrigger><TabsTrigger value="compact">{t("紧凑", "Compact")}</TabsTrigger></TabsList></Tabs></div>
        </FormItem></Form>
      </SettingsPanel>
      <SettingsPanel title={t("字体与排版", "Typography")} variant={panelVariant}>
        <Form columns={1}>
        <FormItem variant="inline" label={t("界面字体", "UI font")}><Select label={t("界面字体", "UI font")} value={uiFont} onValueChange={setUiFont} options={[{ value: "system", label: t("系统默认", "System default") }, { value: "noto", label: "Noto Sans SC" }, { value: "yahei", label: "Microsoft YaHei UI" }]} /></FormItem>
        <FormItem variant="inline" label={t("内容字体", "Content font")}><Select label={t("内容字体", "Content font")} value={contentFont} onValueChange={setContentFont} options={[{ value: "ui", label: t("跟随界面", "Same as UI") }, { value: "noto", label: "Noto Sans SC" }, { value: "yahei", label: "Microsoft YaHei" }]} /></FormItem>
        <FormItem variant="inline" label={t("代码字体", "Code font")}><Select label={t("代码字体", "Code font")} value={codeFont} onValueChange={setCodeFont} options={[{ value: "system", label: t("系统等宽", "System mono") }, { value: "consolas", label: "Consolas" }]} /></FormItem>
        <FormItem variant="inline" label={t("界面字号", "UI size")}><Input label={t("界面字号", "UI size")} hideLabel type="number" defaultValue={14} min={12} max={18} step={1} unit="px" /></FormItem>
        <FormItem variant="inline" label={t("内容字号", "Content size")}><Input label={t("内容字号", "Content size")} hideLabel type="number" defaultValue={15} min={13} max={20} step={1} unit="px" /></FormItem>
        <FormItem variant="inline" label={t("代码字号", "Code size")}><Input label={t("代码字号", "Code size")} hideLabel type="number" defaultValue={12} min={10} max={18} step={1} unit="px" /></FormItem>
        <FormItem variant="inline" label={t("行高", "Line height")}><Input label={t("行高", "Line height")} hideLabel type="number" defaultValue={1.625} min={1.4} max={2} step={0.025} /></FormItem>
        </Form>
      </SettingsPanel>
    </SettingsColumns>
  </SettingsPage></div>;
}
