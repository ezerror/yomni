import { useState } from "react";
import { FileText, Maximize2, PanelRight, Plus, Terminal } from "@modera/ui/icons";
import { PanelDockAction, PanelDockContent, PanelDockHeader, PanelDockLauncher, PanelDockLauncherItem, PanelDockSurface, PanelDockTab, PanelDockToolbar, useUi } from "@modera/ui";

export default function PanelDockPreview() {
  const { locale } = useUi();
  const en = locale === "en";
  const [tabs, setTabs] = useState(["terminal", "notes"]);
  const [active, setActive] = useState("terminal");
  const close = (value: string) => {
    const next = tabs.filter((item) => item !== value);
    setTabs(next);
    if (active === value) setActive(next[0] ?? "");
  };
  return <PanelDockSurface style={{ width: "min(100%, 620px)", height: 360 }}>
    <PanelDockHeader role="tablist" aria-label={en ? "Extension panels" : "扩展面板"}>
      <PanelDockAction aria-label={en ? "New panel" : "新建面板"}><Plus size={16} /></PanelDockAction>
      {tabs.map(value => <PanelDockTab key={value} active={active === value} icon={value === "terminal" ? <Terminal size={14} /> : <FileText size={14} />} onSelect={() => setActive(value)} onClose={() => close(value)} closeLabel={en ? "Close tab" : "关闭标签"}>{value === "terminal" ? en ? "Terminal" : "终端" : en ? "Notes" : "笔记"}</PanelDockTab>)}
      <PanelDockToolbar><PanelDockAction aria-label={en ? "Expand" : "展开"}><Maximize2 size={16} /></PanelDockAction><PanelDockAction aria-label={en ? "Hide panel" : "收起面板"}><PanelRight size={16} /></PanelDockAction></PanelDockToolbar>
    </PanelDockHeader>
    {!tabs.length ? <PanelDockLauncher heading={en ? "Open a panel" : "打开面板"}>{["terminal", "notes"].map((value, index) => <PanelDockLauncherItem key={value} icon={value === "terminal" ? <Terminal size={16} /> : <FileText size={16} />} shortcut={String(index + 1)} onClick={() => { setTabs([value]); setActive(value); }}>{value === "terminal" ? en ? "Terminal" : "终端" : en ? "Notes" : "笔记"}</PanelDockLauncherItem>)}</PanelDockLauncher> : tabs.map(value => <PanelDockContent key={value} active={active === value}><strong>{value === "terminal" ? en ? "Interactive terminal" : "交互式终端" : en ? "Project notes" : "项目笔记"}</strong><p>{en ? "The host supplies panel data and lifecycle behavior." : "宿主提供面板数据与生命周期行为。"}</p></PanelDockContent>)}
  </PanelDockSurface>;
}
