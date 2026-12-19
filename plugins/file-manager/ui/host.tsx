// @ts-expect-error Shared capsule styles are embedded into the panel ShadowRoot.
import capsuleCss from "@yomni/ui/capsule-toolbar.css";
import React from "react";
import { UiProvider } from "@yomni/ui";
import { resolveLocale } from "@yomni/contracts";
import App from "./index";
import { HighlightPool } from "./HighlightPool";
// @ts-expect-error CSS is bundled as text for the host entry.
import css from "./style.css";
// @ts-expect-error CSS is bundled as text for the host entry.
import uiCss from "@yomni/ui/host-styles.css";
// @ts-expect-error Text CSS imports do not expand styles.css @import rules.
import menuCss from "@yomni/ui/menu.css";
// @ts-expect-error Shared Markdown CSS is embedded into the panel ShadowRoot.
import markdownCss from "@yomni/ui/markdown.css";
export default function FileManagerPanel(
  props: React.ComponentProps<typeof App>,
) {
  const theme = props.snapshot.theme;
  const colors = theme?.colors;
  const palette = (
    ["page", "card", "control", "ink", "muted", "line", "soft"] as const
  )
    .filter((key) => colors?.[key])
    .map((key) => `--yomni-${key}:${colors![key]};`)
    .join("");
  const variables = `:host { color-scheme:${theme?.mode ?? "light"}; ${palette} ${theme?.accent ? `--yomni-accent:${theme.accent};` : ""} }`;
  return (
    <>
      <style>
        {uiCss +
          menuCss +
          markdownCss +
          css
            .replaceAll(":root", ":host")
            .replace(/html,\s*body,\s*#root/g, ":host, .file-manager-root")
            .replace(/body\s*\{/g, ":host {") +
          capsuleCss +
          variables}
      </style>
      <UiProvider
        theme={theme?.mode}
        locale={
          resolveLocale(props.snapshot.locale, ["en", "zh"]) === "zh"
            ? "zh-CN"
            : "en"
        }
        style={
          {
            height: "100%",
            ...Object.fromEntries(
              (
                [
                  "page",
                  "card",
                  "control",
                  "ink",
                  "muted",
                  "line",
                  "soft",
                ] as const
              )
                .filter((key) => colors?.[key])
                .map((key) => [`--yomni-${key}`, colors![key]]),
            ),
            ...(theme?.accent ? { "--yomni-accent": theme.accent } : {}),
          } as React.CSSProperties
        }
      >
        <div className="file-manager-root" style={{ height: "100%" }}>
          <HighlightPool>
            <App {...props} />
          </HighlightPool>
        </div>
      </UiProvider>
    </>
  );
}
