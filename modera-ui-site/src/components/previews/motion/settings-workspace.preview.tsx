import { useState } from "react";
import { Palette, SlidersHorizontal } from "@modera/ui/icons";
import { AnimatedSidebar, AnimatedSidebarContent, AnimatedSidebarItem, AnimatedSidebarTrigger, SettingsWorkspace, useUi } from "@modera/ui";

export default function SettingsWorkspacePreview() {
  const [page, setPage] = useState("general");
  const en = useUi().locale === "en";
  const sidebar = <AnimatedSidebar><AnimatedSidebarContent><AnimatedSidebarTrigger /><AnimatedSidebarItem icon={<SlidersHorizontal size={18} />} active={page === "general"} onClick={() => setPage("general")}>{en ? "General" : "通用设置"}</AnimatedSidebarItem><AnimatedSidebarItem icon={<Palette size={18} />} active={page === "theme"} onClick={() => setPage("theme")}>{en ? "Appearance" : "主题设置"}</AnimatedSidebarItem></AnimatedSidebarContent></AnimatedSidebar>;
  return <SettingsWorkspace className="sample-workspace-preview" title={en ? "Settings" : "设置"} sidebar={sidebar}><div className="sample-workspace-preview-content"><h3>{page === "general" ? en ? "General" : "通用设置" : en ? "Appearance" : "主题设置"}</h3><p>{en ? "Existing settings pages render here." : "右侧接入已有的设置页面。"}</p></div></SettingsWorkspace>;
}
