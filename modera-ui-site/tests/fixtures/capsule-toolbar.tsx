import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { CapsuleGroup, CapsuleButton, Input, Menu, UiProvider } from "@modera/ui";
import { File } from "@modera/ui/icons";
import ui from "@modera/ui/styles.css?inline";
import capsule from "@modera/ui/capsule-toolbar.css?inline";
import browser from "../../../../plugins/pal-browser/ui/browser/style.css?inline";
import extensions from "../../../../plugins/pal-browser/ui/browser/extensions.css?inline";
import files from "../../../../plugins/pal-file-manager/ui/style.css?inline";
import review from "../../../../plugins/pal-git/ui/style.css?inline";

function Example({ name, css }: { name: string; css: string }) {
  const [dark, setDark] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [address, setAddress] = useState("https://www.baidu.com/");
  return <><style>{ui + css.replaceAll(":root", ":host") + capsule}</style><UiProvider theme={dark ? "dark" : "light"} density="compact">
    <button onClick={() => setDark(!dark)}>Theme</button>
    <div className={name === "browser" ? "browser-panel" : name === "files" ? "shell" : "review-app"} style={{ height: 150 }}>
      <div className={name === "browser" ? "browser-toolbar" : name === "files" ? "file-actions" : "review-toolbar"}>
        {name === "browser" && <div className="browser-address"><File /><Input className="browser-address-input" label="Address" hideLabel value={address} onChange={setAddress} suggestions={[{value: "https://example.com/", label: "Example"}]} filterSuggestions={false} onSuggestionSelect={setAddress} /></div>}
        <CapsuleGroup className={name === "browser" ? "browser-toolbar-group browser-actions" : name === "files" ? "file-action-capsule" : "review-tools"} aria-label="Actions">
          <CapsuleButton aria-label="Action" onClick={() => setPressed(!pressed)} aria-pressed={pressed}><File /></CapsuleButton>
          <CapsuleButton aria-label="Disabled" disabled><File /></CapsuleButton>
          <CapsuleButton aria-label="Accent action" hoverTone="accent"><File /></CapsuleButton>
          <CapsuleButton aria-label="Accent disabled" hoverTone="accent" disabled><File /></CapsuleButton>
          <Menu className={name === "review" ? "review-options-menu" : undefined} label="Options" triggerContent={<File />} items={[{ label: "Example", onSelect() {} }]} />
        </CapsuleGroup>
      </div>
    </div>
  </UiProvider></>;
}
for (const [name, css] of [["browser", browser + extensions], ["files", files], ["review", review]]) {
  const host = document.createElement("div"); host.id = name; document.getElementById("root")!.append(host);
  const shadow = host.attachShadow({ mode: "open" }); const mount = document.createElement("div"); shadow.append(mount);
  createRoot(mount).render(<Example name={name} css={css} />);
}
