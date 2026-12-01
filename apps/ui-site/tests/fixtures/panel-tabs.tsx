import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { PanelDockTab, PanelTabStrip, PanelTabList, UiProvider } from "@yomni/ui";
import { File } from "@yomni/ui/icons";
import styles from "@yomni/ui/styles.css?inline";

function Fixture() {
  const [tabs, setTabs] = useState(Array.from({ length: 40 }, (_, index) => ({ id: String(index), label: `Document ${index} with a long title` })));
  const [active, setActive] = useState("39");
  const [open, setOpen] = useState(false);
  const [dark, setDark] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const tabId = (id: string) => `fixture-tab-${id}`;
  function closeTab(id: string) {
    const remaining = tabs.filter((tab) => tab.id !== id);
    setTabs(remaining);
    if (active === id) setActive(remaining.at(-1)?.id ?? "");
  }
  return <UiProvider theme={dark ? "dark" : "light"} density="compact">
    <button onClick={() => setDark(value => !value)}>Theme</button>
    <button onClick={() => setNarrow(value => !value)}>Resize</button>
    <button onClick={() => setActive("0")}>First</button>
    <button onClick={() => { setTabs(current => current.slice(0, 1)); setActive(tabs[0]?.id ?? ""); }}>One tab</button>
    <button onClick={() => setTabs(current => [...current, { id: String(current.length), label: `Added ${current.length}` }])}>Add tab</button>
    <div data-header style={{ display: "flex", width: narrow ? 360 : 640, background: "var(--yomni-page)" }}>
      <PanelTabStrip activeId={active} listLabel="Search tabs" trailingAction={<button data-add aria-label="New tab">+</button>} onOpenList={() => setOpen(true)}>
        {tabs.map(tab => <div key={tab.id} data-panel-tab-id={tab.id}><PanelDockTab id={tabId(tab.id)} icon={<File size={16} />} title={tab.label} active={active === tab.id} onSelect={() => setActive(tab.id)} onClose={() => closeTab(tab.id)}>{tab.label}</PanelDockTab></div>)}
      </PanelTabStrip>
      <button data-tools>Tools</button>
    </div>
    <div role="tabpanel" aria-labelledby={tabId(active)}>Selected document</div>
    {open && <div style={{ width: 290, padding: 8, background: "var(--yomni-page)" }}><PanelTabList items={tabs.map(tab => ({ ...tab, icon: <File size={16} /> }))} activeId={active} searchLabel="Search tabs" emptyLabel="No matching tabs" closeLabel="Close tab" onSelect={id => { setActive(id); setOpen(false); }} onClose={id => setTabs(current => current.filter(tab => tab.id !== id))} /></div>}
  </UiProvider>;
}
const shadow = document.getElementById("root")!.attachShadow({ mode: "open" });
const style = document.createElement("style");
style.textContent = styles;
shadow.append(style);
const target = document.createElement("div");
shadow.append(target);
createRoot(target).render(<Fixture />);
