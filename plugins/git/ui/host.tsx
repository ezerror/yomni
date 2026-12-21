import React from "react";
// @ts-expect-error Only the full review renders Markdown previews.
import markdownCss from "@yomni/ui/markdown.css";
import App from "./index";
import { HighlightPool } from "./HighlightPool";
import { ReviewHoverPreview } from "./ReviewHoverPreview";
import ReviewMessage, { ReviewSurface } from "./message-host";

export { preparePanelResources } from "./HighlightPool";

const loadPanel = async () => ReviewPanel;

export default function ReviewPanel(props: React.ComponentProps<typeof App>): React.ReactElement {
  const preview = (props.snapshot.view.data as { preview?: boolean } | undefined)?.preview;
  if (props.snapshot.slot === "message") {
    // Older hosts still route both presentations through this entry.
    if (!preview) return <ReviewMessage {...props} loadPanel={loadPanel} />;
    // The message already owns the themed ShadowRoot and popover.
    return <HighlightPool><ReviewHoverPreview snapshot={props.snapshot} /></HighlightPool>;
  }
  return (
    <ReviewSurface {...props} markdownCss={markdownCss}>
      {preview ? (
        <HighlightPool><ReviewHoverPreview snapshot={props.snapshot} /></HighlightPool>
      ) : <App {...props} />}
    </ReviewSurface>
  );
}
