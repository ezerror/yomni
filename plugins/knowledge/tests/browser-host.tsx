import uiStylesCss from "@yomni/ui/host-styles.css";
import React from "react";
import * as reactDom from "react-dom";
import { createRoot } from "react-dom/client";
import * as uiFull from "@yomni/ui";
import * as uiMarkdown from "@yomni/ui/markdown";
import * as uiToolExecution from "@yomni/ui/tool-execution";

// Test-only host: the product ships a renderer module, never an HTML frontend.
globalThis.__yomniTrustedRenderer = {
  react: React,
  reactDom,
  uiStylesCss,
  uiFull,
  uiMarkdown,
  uiToolExecution,
  uiMarkdownCss: globalThis.__testMarkdownCss,
};
const { createYomniFrontendModule } = await import("/index.js");
const { default: Workbench } = createYomniFrontendModule();
const snapshot = await window.yomniPlugin.snapshot();
createRoot(document.getElementById("root")!).render(
  <Workbench api={window.yomniPlugin} snapshot={snapshot} active />,
);
