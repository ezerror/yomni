// @ts-expect-error Shared capsule styles are embedded into the panel ShadowRoot.
import capsuleCss from "@yomni/ui/capsule-toolbar.css";
import React from "react";
import BrowserPanel from "./browser/browser-panel";
import type { BrowserProps } from "./browser/types";
import { UiProvider } from "@yomni/ui";
import { resolveLocale } from "@yomni/contracts";
// @ts-expect-error The host renderer embeds its styles in the panel ShadowRoot.
import css from "./browser/style.css";
// @ts-expect-error CSS is bundled as text for the host ShadowRoot.
import extensionCss from "./browser/extensions.css";
// @ts-expect-error Public UI styles are bundled as text in trusted host modules.
import uiCss from "@yomni/ui/host-styles.css";
// @ts-expect-error Text CSS imports do not expand styles.css @import rules.
import menuCss from "@yomni/ui/menu.css";

export default function BrowserHostPanel(props: BrowserProps) {
  const theme = props.snapshot.theme;
  const colors = theme?.colors;
  const variables = colors
    ? `:host{--yomni-page:${colors.page};--yomni-card:${colors.card};--yomni-control:${colors.control};--yomni-ink:${colors.ink};--yomni-muted:${colors.muted};--yomni-line:${colors.line};--yomni-soft:${colors.soft};--yomni-accent:${theme?.accent};}`
    : "";
  return (
    <>
      <style>
        {uiCss + menuCss + css + extensionCss + capsuleCss + variables}
      </style>
      <UiProvider
        density="compact"
        portalContainer={props.overlayRoot}
        theme={theme?.mode}
        locale={
          resolveLocale(props.snapshot.locale, ["en", "zh"]) === "zh"
            ? "zh-CN"
            : "en"
        }
        style={
          {
            height: "100%",
            ...(colors
              ? {
                  "--yomni-page": colors.page,
                  "--yomni-card": colors.card,
                  "--yomni-control": colors.control,
                  "--yomni-ink": colors.ink,
                  "--yomni-muted": colors.muted,
                  "--yomni-line": colors.line,
                  "--yomni-soft": colors.soft,
                  "--yomni-accent": theme?.accent,
                }
              : {}),
          } as React.CSSProperties
        }
      >
        <BrowserPanel {...props} />
      </UiProvider>
    </>
  );
}
