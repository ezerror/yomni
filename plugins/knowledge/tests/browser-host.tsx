import React from "react";
import { createRoot } from "react-dom/client";
import * as uiFull from "@anypal/ui";
import * as uiMarkdown from "@anypal/ui/markdown";
import * as uiToolExecution from "@anypal/ui/tool-execution";

// Test-only host: the product ships a renderer module, never an HTML frontend.
globalThis.__palTrustedRenderer = {
  react: React,
  uiFull,
  uiMarkdown,
  uiToolExecution,
  uiMarkdownCss: globalThis.__testMarkdownCss,
};
const { default: Workbench } = await import("/index.js");
createRoot(document.getElementById("root")!).render(
  <Workbench api={window.palPlugin} />,
);
