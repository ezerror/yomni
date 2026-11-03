import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { UiProvider } from "@anypal/ui";
import { Menu, MenuPanel, MenuAction } from "@anypal/ui/menu";
import { X } from "@anypal/ui/icons";
import css from "@anypal/ui/styles.css?inline";
function Wrapped({ icon }: { icon: boolean }) { return <MenuAction icon={icon ? <X /> : undefined}>Close</MenuAction>; }
function Fixture() {
  const [icon, setIcon] = useState(true), [dark, setDark] = useState(false);
  const [runs, setRuns] = useState(0), [selected, setSelected] = useState(false);
  return <><style>{css}</style><UiProvider density="compact" theme={dark ? "dark" : "light"}>
    <button onClick={() => setIcon(!icon)}>Toggle icon</button><button onClick={() => setDark(!dark)}>Theme</button>
    <div data-testid="actions" style={{ display: "flex", gap: 8 }}>
      <button onClick={() => setRuns(value => value + 1)}>Run</button>
      <Menu label="Actions" items={[{ label: "Inspect", onSelect: () => setSelected(true) }]} />
      <output>{runs} runs / {selected ? "inspected" : "idle"}</output>
    </div>
    <div style={{ width: 240 }}><MenuPanel label="Mixed"><Wrapped icon={icon} /><MenuAction disabled>Disabled</MenuAction><MenuAction>Plain</MenuAction></MenuPanel></div>
    <div style={{ width: 240 }}><MenuPanel label="Text only"><MenuAction>Text</MenuAction><MenuAction disabled>Unavailable</MenuAction></MenuPanel></div>
    <div style={{ width: 240 }}><MenuPanel label="Parent"><MenuAction>Parent text</MenuAction><MenuPanel label="Child"><MenuAction icon={<X />}>Child icon</MenuAction></MenuPanel></MenuPanel></div>
  </UiProvider></>;
}
const shadow = document.getElementById("root")!.attachShadow({ mode: "open" });
const mount = document.createElement("div"); shadow.append(mount); createRoot(mount).render(<Fixture />);
