// @ts-expect-error Shared motion and change meter styles for isolated messages.
import motionCss from "@yomni/ui/workspace-motion.css";
// @ts-expect-error Shared capsule styles are embedded into the panel ShadowRoot.
import capsuleCss from "@yomni/ui/capsule-toolbar.css";
// @ts-expect-error Shared button styles are embedded into the message ShadowRoot.
import controlsCss from "@yomni/ui/shared-controls.css";
import React from "react";
import { UiProvider } from "@yomni/ui";
import App from "./index";
import { HighlightPool } from "./HighlightPool";
import { ReviewHoverPreview } from "./ReviewHoverPreview";
import { TurnChangesCard } from "./TurnChangesCard";
// @ts-expect-error Plugin-owned card styles are embedded in its ShadowRoot.
import cardCss from "./turn-changes.css";
// @ts-expect-error CSS is bundled as text for the host entry.
import css from "./style.css";
// @ts-expect-error CSS is bundled as text for the host entry.
import tooltipCss from "@yomni/ui/tooltip.css";
// @ts-expect-error CSS is embedded into the panel ShadowRoot.
import scrollbarCss from "@yomni/ui/scroll-area.css";
// @ts-expect-error Shared menu CSS is embedded into the panel ShadowRoot.
import menuCss from "@yomni/ui/menu.css";
// @ts-expect-error Shared Markdown CSS is embedded into the panel ShadowRoot.
import markdownCss from "@yomni/ui/markdown.css";
export default function ReviewPanel(props: React.ComponentProps<typeof App>) {
  const colors = props.snapshot.theme?.colors;
  const message = props.snapshot.slot === "message";
  const palette = (
    ["page", "card", "control", "ink", "muted", "line", "soft"] as const
  )
    .filter((key) => colors?.[key])
    .map((key) => `--yomni-${key}:${colors![key]};`)
    .join("");
  const variables = `:host { color-scheme:${props.snapshot.theme?.mode ?? "light"}; ${palette} ${props.snapshot.theme?.accent ? `--yomni-accent:${props.snapshot.theme.accent};` : ""} }`;
  return (
    <>
      <style>
        {menuCss +
          scrollbarCss +
          tooltipCss +
          markdownCss +
          css
            .replaceAll(":root", ":host")
            .replace(/html,\s*body,\s*#root/g, ":host, .review-root") +
          capsuleCss +
          (message ? controlsCss + motionCss : "") +
          cardCss +
          variables}
      </style>
      <div
        className="review-root"
        style={{ height: message ? "auto" : "100%" }}
      >
        {message ? (
          <UiProvider
            theme={props.snapshot.theme?.mode ?? "light"}
            density="compact"
            inheritTheme
            locale={props.snapshot.locale.startsWith("zh") ? "zh-CN" : "en"}
          >
            <TurnChangesCard {...props} />
          </UiProvider>
        ) : (
          <HighlightPool>
            {(props.snapshot.view.data as { preview?: boolean } | undefined)
              ?.preview ? (
              <ReviewHoverPreview snapshot={props.snapshot} />
            ) : (
              <App {...props} />
            )}
          </HighlightPool>
        )}
      </div>
    </>
  );
}
