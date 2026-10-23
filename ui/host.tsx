// @ts-expect-error Shared capsule styles are embedded into the panel ShadowRoot.
import capsuleCss from "@pal/ui/capsule-toolbar.css";
import React from "react";
import { UiProvider } from "@pal/ui";
import App from "./index";
import { HighlightPool } from "./HighlightPool";
import { ReviewHoverPreview } from "./ReviewHoverPreview";
import { TurnChangesCard } from "./TurnChangesCard";
import { TurnChangeIndicator } from "./TurnChangeIndicator";
// @ts-expect-error Plugin-owned card styles are embedded in its ShadowRoot.
import cardCss from "./turn-changes.css";
// @ts-expect-error CSS is bundled as text for the host entry.
import css from "./style.css";
// @ts-expect-error CSS is bundled as text for the host entry.
import tooltipCss from "@pal/ui/tooltip.css";
// @ts-expect-error CSS is embedded into the panel ShadowRoot.
import scrollbarCss from "@pal/ui/scroll-area.css";
// @ts-expect-error Shared menu CSS is embedded into the panel ShadowRoot.
import menuCss from "@pal/ui/menu.css";
// @ts-expect-error Shared Markdown CSS is embedded into the panel ShadowRoot.
import markdownCss from "@pal/ui/markdown.css";
export default function ReviewPanel(props: React.ComponentProps<typeof App>) {
  const colors = props.snapshot.theme?.colors;
  const message = props.snapshot.slot === "message";
  const indicator =
    (props.snapshot.view.data as { kind?: string } | undefined)?.kind ===
    "indicator";
  const palette = (
    ["page", "card", "control", "ink", "muted", "line", "soft"] as const
  )
    .filter((key) => colors?.[key])
    .map((key) => `--mu-${key}:${colors![key]};`)
    .join("");
  const variables = `:host { color-scheme:${props.snapshot.theme?.mode ?? "light"}; ${palette} ${props.snapshot.theme?.accent ? `--mu-accent:${props.snapshot.theme.accent};` : ""} }`;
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
          cardCss +
          variables}
      </style>
      <div
        className="review-root"
        style={{ height: message || indicator ? "auto" : "100%" }}
      >
        {indicator ? (
          <UiProvider
            theme={props.snapshot.theme?.mode ?? "light"}
            density="compact"
            inheritTheme
            locale={props.snapshot.locale.startsWith("zh") ? "zh-CN" : "en"}
          >
            <TurnChangeIndicator {...props} />
          </UiProvider>
        ) : message ? (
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
