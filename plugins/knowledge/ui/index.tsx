import React from "react";
import { App } from "./workbench.tsx";
import uiCss from "@anypal/ui/styles.css";
import markdownCss from "@anypal/ui/markdown.css";
import editorCss from "@blocknote/mantine/style.css";
import workbenchCss from "./style.css";
import type { WorkbenchApi } from "./host-api.ts";

/** Same React realm and DOM as the desktop; the host owns the mount lifecycle. */
export default function KnowledgeWorkbench(props: {
  api: WorkbenchApi;
  overlayRoot?: HTMLElement | undefined;
}) {
  return (
    <>
      <style>{uiCss + markdownCss + editorCss + workbenchCss}</style>
      <App {...props} />
    </>
  );
}
