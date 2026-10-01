import { Tooltip } from "@modera/ui";
import { Home, Settings, Box, CalendarDays, Clock, Files } from "lucide-react";
import { localizeMetadata, type PluginUiDescriptor } from "@modera/contracts";
import { useTranslation } from "react-i18next";
import { NotificationEntry } from "../features/notifications/NotificationEntry";

export function workbenchTitle(item: PluginUiDescriptor, language: string) {
  return item.workbench ? localizeMetadata(item.workbench, language).title : item.id;
}
export function ActivityBar({ items, active, onHome, onSettings, onWorkbench }: { items: readonly PluginUiDescriptor[]; active: string; onHome(): void; onSettings(): void; onWorkbench(id: string): void }) {
  const { i18n, t } = useTranslation("core");
  const home = i18n.language.startsWith("zh") ? "主页" : "Home";
  return <nav className="activity-bar" aria-label={i18n.language.startsWith("zh") ? "工作台导航" : "Workbench navigation"}>
    <div className="activity-bar-primary">
      <Tooltip content={home}><button type="button" aria-label={home} aria-current={active === "home" ? "page" : undefined} onClick={onHome}><Home size={21} /></button></Tooltip>
      {items.map(item => { const title = workbenchTitle(item, i18n.language); const Icon = { box: Box, calendar: CalendarDays, clock: Clock, files: Files }[item.workbench?.icon ?? "box"]; return <Tooltip key={item.id} content={title}><button type="button" aria-label={title} aria-current={active === item.id ? "page" : undefined} onClick={() => onWorkbench(item.id)}><Icon size={21} /></button></Tooltip>; })}
    </div>
    <div className="activity-bar-footer">
      <NotificationEntry />
      <Tooltip content={t("navigation.settings")}><button type="button" aria-label={t("navigation.settings")} aria-current={active === "settings" ? "page" : undefined} onClick={onSettings}><Settings size={21} /></button></Tooltip>
    </div>
  </nav>;
}
