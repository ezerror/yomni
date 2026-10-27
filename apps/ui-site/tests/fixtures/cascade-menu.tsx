import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { Menu, UiProvider } from "@anypal/ui";
import css from "@anypal/ui/styles.css?inline";

function Fixture() {
  const [dark, setDark] = useState(false);
  const items = [
    {
      label: "First",
      children: [
        { label: "Child one" },
        { label: "Child two" },
        { label: "Child three" },
        { label: "Child four" },
      ],
    },
    { label: "Second", children: [{ label: "Other child" }] },
    { label: "Disabled", disabled: true },
    { label: "Plain" },
  ];
  return (
    <>
      <style>{css}</style>
      <UiProvider density="compact" theme={dark ? "dark" : "light"}>
        <button onClick={() => setDark(!dark)}>Theme</button>
        <div style={{ position: "fixed", top: 100, left: 100, width: 160 }}>
          <Menu label="Left menu" items={items} triggerContent="Open">
            Left
          </Menu>
        </div>
        <div style={{ position: "fixed", top: 100, right: 50, width: 160 }}>
          <Menu label="Right menu" items={items} triggerContent="Open">
            Right
          </Menu>
        </div>
        <div style={{ position: "fixed", bottom: 20, left: 20, width: 40 }}>
          <Menu
            label="Side menu"
            items={items}
            triggerContent="Open"
            popupPlacement="right-end"
          />
        </div>
        <div style={{ position: "fixed", bottom: 20, right: 20, width: 40 }}>
          <Menu
            label="Edge menu"
            items={items}
            triggerContent="Open"
            popupPlacement="right-end"
          />
        </div>
      </UiProvider>
    </>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
