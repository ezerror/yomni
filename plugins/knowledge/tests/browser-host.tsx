import React from "react";
import { createRoot } from "react-dom/client";
import * as uiFull from "@yomni/ui";
import * as uiMarkdown from "@yomni/ui/markdown";
import * as uiToolExecution from "@yomni/ui/tool-execution";

// Test-only host: the product ships a renderer module, never an HTML frontend.
globalThis.__yomniTrustedRenderer = {
  react: React,
  uiFull,
  uiMarkdown,
  uiToolExecution,
  uiMarkdownCss: globalThis.__testMarkdownCss,
};
const { default: Workbench } = await import("/index.js");
createRoot(document.getElementById("root")!).render(
  <Workbench api={window.yomniPlugin} />,
);
