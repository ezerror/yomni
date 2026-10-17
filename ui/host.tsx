import React from "react";
import App from "./index";
import { HighlightPool } from "./HighlightPool";
// @ts-expect-error CSS is bundled as text for the host entry.
import css from "./style.css";
// @ts-expect-error CSS is bundled as text for the host entry.
import uiCss from "@pal/ui/styles.css";
// @ts-expect-error Shared Markdown CSS is embedded into the panel ShadowRoot.
import markdownCss from "@pal/ui/markdown.css";
export default function FileManagerPanel(
  props: React.ComponentProps<typeof App>,
) {
  const theme = props.snapshot.theme;
  const colors = theme?.colors;
  const variables = colors
    ? `:host { --bg:${colors.page}; --surface:${colors.card}; --text:${colors.ink}; --muted:${colors.muted}; --border:${colors.line}; --accent:${theme?.accent}; }`
    : "";
  return (
    <>
      <style>
        {uiCss +
          markdownCss +
          css
            .replaceAll(":root", ":host")
            .replace(/html,\s*body,\s*#root/g, ":host, .file-manager-root")
            .replace(/body\s*\{/g, ":host {") +
          variables}
      </style>
      <div className="file-manager-root" style={{ height: "100%" }}>
        <HighlightPool>
          <App {...props} />
        </HighlightPool>
      </div>
    </>
  );
}
