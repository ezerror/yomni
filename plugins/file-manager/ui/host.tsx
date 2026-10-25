// @ts-expect-error Shared capsule styles are embedded into the panel ShadowRoot.
import capsuleCss from "@anypal/ui/capsule-toolbar.css";
import React from "react";
import { UiProvider } from "@anypal/ui";
import { resolveLocale } from "@anypal/contracts";
import App from "./index";
import { HighlightPool } from "./HighlightPool";
// @ts-expect-error CSS is bundled as text for the host entry.
import css from "./style.css";
// @ts-expect-error CSS is bundled as text for the host entry.
import uiCss from "@anypal/ui/styles.css";
// @ts-expect-error Text CSS imports do not expand styles.css @import rules.
import menuCss from "@anypal/ui/menu.css";
// @ts-expect-error Shared Markdown CSS is embedded into the panel ShadowRoot.
import markdownCss from "@anypal/ui/markdown.css";
export default function FileManagerPanel(
  props: React.ComponentProps<typeof App>,
) {
  const theme = props.snapshot.theme;
  const colors = theme?.colors;
  const palette = (
    ["page", "card", "control", "ink", "muted", "line", "soft"] as const
  )
    .filter((key) => colors?.[key])
    .map((key) => `--mu-${key}:${colors![key]};`)
    .join("");
  const variables = `:host { color-scheme:${theme?.mode ?? "light"}; ${palette} ${theme?.accent ? `--mu-accent:${theme.accent};` : ""} }`;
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
                .map((key) => [`--mu-${key}`, colors![key]]),
            ),
            ...(theme?.accent ? { "--mu-accent": theme.accent } : {}),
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
