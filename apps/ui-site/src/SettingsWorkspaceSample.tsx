import { useState } from "react";
import { BarChart3, Globe2, Monitor, Palette, Plug, SlidersHorizontal, TerminalSquare } from "@anypal/ui/icons";
import { AnimatedSidebar, AnimatedSidebarContent, AnimatedSidebarGroup, AnimatedSidebarItem, SettingsWorkspace, type Density, type Locale, type Theme } from "@anypal/ui";
import GeneralSample from "./GeneralSample";
import ThemeSample from "./ThemeSample";
import ModelSample from "./ModelSample";
import PluginSample from "./PluginSample";
import TerminalSample from "./TerminalSample";
import Sample from "./Sample";
import BrowserSample from "./BrowserSample";
import UsageSample from "./UsageSample";

type Page = "general" | "theme" | "models" | "plugins" | "terminal" | "usage" | "proxy" | "browser";
export default function SettingsWorkspaceSample({ locale, theme, onThemeChange, density, onDensityChange, accent, onAccentChange }: { locale: Locale; theme: Theme; onThemeChange: (theme: Theme) => void; density: Density; onDensityChange: (density: Density) => void; accent: string; onAccentChange: (color: string) => void }) {
  const [page, setPage] = useState<Page>("plugins");
  const t = (zh: string, en: string) => locale === "en" ? en : zh;
  const item = (id: Page, label: string, Glyph: typeof Plug) => <AnimatedSidebarItem key={id} icon={<Glyph size={18} />} active={page === id} onClick={() => setPage(id)}>{label}</AnimatedSidebarItem>;
  const sidebar = <AnimatedSidebar aria-label={t("设置导航", "Settings navigation")}><AnimatedSidebarContent>
    <AnimatedSidebarGroup label={t("偏好", "Preferences")}>{item("general", t("通用设置", "General"), SlidersHorizontal)}{item("theme", t("主题设置", "Appearance"), Palette)}</AnimatedSidebarGroup>
    <AnimatedSidebarGroup label={t("工作台", "Workspace")}>{item("models", t("模型", "Models"), Plug)}{item("plugins", t("插件", "Plugins"), Plug)}{item("terminal", t("终端设置", "Terminal"), TerminalSquare)}</AnimatedSidebarGroup>
    <AnimatedSidebarGroup label={t("连接", "Connections")}>{item("proxy", t("代理和搜索引擎", "Proxy and search"), Globe2)}{item("browser", t("浏览器设置", "Browser"), Monitor)}</AnimatedSidebarGroup>
    <AnimatedSidebarGroup label={t("统计", "Statistics")}>{item("usage", t("用量统计", "Usage"), BarChart3)}</AnimatedSidebarGroup>
  </AnimatedSidebarContent></AnimatedSidebar>;
  return <SettingsWorkspace className="sample-settings-workspace" title={t("设置", "Settings")} sidebar={sidebar} onClose={() => { location.hash = "/components"; }} closeLabel={t("关闭设置", "Close settings")}>
    {page === "general" && <GeneralSample locale={locale} />}
    {page === "theme" && <ThemeSample locale={locale} theme={theme} onThemeChange={onThemeChange} panelVariant="preferences" tabsVariant="segment" density={density} onDensityChange={onDensityChange} accent={accent} onAccentChange={onAccentChange} />}
    {page === "models" && <ModelSample locale={locale} view="list" />}
    {page === "plugins" && <PluginSample locale={locale} view="list" defaultPage="discover" />}
    {page === "terminal" && <TerminalSample locale={locale} />}
    {page === "usage" && <UsageSample locale={locale} />}
    {page === "proxy" && <Sample locale={locale} panelVariant="card" buttonVariant="default" />}
    {page === "browser" && <BrowserSample locale={locale} />}
  </SettingsWorkspace>;
}
