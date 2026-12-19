import React from "react";
import App from "./index";
import { HighlightPool } from "./HighlightPool";
import { ReviewHoverPreview } from "./ReviewHoverPreview";
import ReviewMessage, { ReviewSurface } from "./message-host";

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
    <ReviewSurface {...props}>
      <HighlightPool>
        {preview ? <ReviewHoverPreview snapshot={props.snapshot} /> : <App {...props} />}
      </HighlightPool>
    </ReviewSurface>
  );
}
