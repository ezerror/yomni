import React from "react";
import { App } from "./workbench.tsx";
import uiCss from "@yomni/ui/host-styles.css";
import markdownCss from "@yomni/ui/markdown.css";
import editorCss from "@blocknote/mantine/style.css";
import workbenchCss from "./style.css";
import type { PluginHostWorkbenchProps } from "@yomni/contracts";

/** Same React realm and DOM as the desktop; the host owns the mount lifecycle. */
export default function KnowledgeWorkbench(props: PluginHostWorkbenchProps) {
  return (
    <>
      <style>{uiCss + markdownCss + editorCss + workbenchCss}</style>
      <App {...props} />
    </>
  );
}
