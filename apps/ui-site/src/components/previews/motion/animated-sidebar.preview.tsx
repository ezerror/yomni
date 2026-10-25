import { useState } from "react";
import { Building2, ChevronRight, ChevronsUpDown, CircleUserRound, Command, Inbox, LayoutGrid, ListTodo, NotebookTabs, Search, Sparkles, Target, Workflow } from "@anypal/ui/icons";
import { AnimatedSidebar, AnimatedSidebarContent, AnimatedSidebarFooter, AnimatedSidebarGroup, AnimatedSidebarHeader, AnimatedSidebarInset, AnimatedSidebarItem, AnimatedSidebarProvider, AnimatedSidebarTrigger, useUi } from "@anypal/ui";

export default function AnimatedSidebarPreview() {
  const [active, setActive] = useState("People");
  const en = useUi().locale === "en";
  const destinations = [
    { label: "People", icon: CircleUserRound },
    { label: "Companies", icon: Building2 },
    { label: "Opportunities", icon: Target },
    { label: "Tasks", icon: ListTodo },
    { label: "Notes", icon: NotebookTabs },
    { label: "Workflows", icon: Workflow },
    { label: "Dashboard", icon: LayoutGrid },
  ];
  const item = (label: string, Glyph: typeof Search, badge?: string) => <AnimatedSidebarItem key={label} active={active === label} onClick={() => setActive(label)} icon={<Glyph size={17} />} badge={badge}>{label}</AnimatedSidebarItem>;
  return <AnimatedSidebarProvider className="sample-animated-sidebar-preview"><AnimatedSidebar><AnimatedSidebarContent>
    <AnimatedSidebarHeader><span className="sample-workspace-brand"><Command size={17} /></span><strong className="sample-workspace-brand-label">Acme Inc</strong><ChevronsUpDown className="sample-sidebar-chevron" size={14} /></AnimatedSidebarHeader>
    <AnimatedSidebarGroup label="">{item("Search", Search)}{item("AI Assistant", Sparkles)}{item("Inbox", Inbox, "4")}</AnimatedSidebarGroup>
    <AnimatedSidebarGroup label="Workspaces" collapsible>{destinations.map(({ label, icon }) => item(label, icon))}</AnimatedSidebarGroup>
    <AnimatedSidebarFooter><div className="sample-sidebar-profile"><span>AS</span><div><strong>Ava Stone</strong><small>ava@solace.app</small></div><ChevronRight size={16} /></div></AnimatedSidebarFooter>
  </AnimatedSidebarContent></AnimatedSidebar><AnimatedSidebarInset className="sample-animated-sidebar-preview-content"><header><AnimatedSidebarTrigger /><span>{active}</span></header><div><small>Wednesday, July 29</small><h3>Good morning, Ava.</h3><p>Your workspace stays in place while the navigation folds down to a focused icon rail.</p></div><footer><small>ACTIVE VIEW</small><strong>{active}</strong></footer></AnimatedSidebarInset></AnimatedSidebarProvider>;
}
