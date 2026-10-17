import { EditorView } from "@codemirror/view";
import { HighlightStyle, defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { oneDarkHighlightStyle } from "@codemirror/theme-one-dark";
import { tags } from "@lezer/highlight";

/** Source view typography: Markdown remains code rather than rendered rich text. */
export function diffTheme(path: string, dark: boolean) {
  const markdown = /\.(?:md|markdown)$/i.test(path);
  const sourceHighlight = HighlightStyle.define([
    { tag: tags.heading, color: dark ? "#ff7b72" : "#cf222e", fontWeight: "400", textDecoration: "none" },
    { tag: tags.meta, color: dark ? "#ff7b72" : "#cf222e" },
    { tag: tags.link, color: dark ? "#79c0ff" : "#0550ae", textDecoration: "none" },
    { tag: tags.url, color: dark ? "#79c0ff" : "#0550ae", textDecoration: "none" },
    { tag: tags.monospace, color: dark ? "#a5d6ff" : "#0a3069" },
    { tag: tags.emphasis, fontStyle: "normal" },
    { tag: tags.strong, fontWeight: "400" },
  ]);
  return [
    syntaxHighlighting(markdown ? sourceHighlight : dark ? oneDarkHighlightStyle : defaultHighlightStyle),
    EditorView.theme({
      "&": { backgroundColor: "var(--review-page)", color: "var(--review-ink)", fontSize: "13px", fontWeight: "400" },
      ".cm-content": { fontFamily: "Consolas, 'Liberation Mono', monospace", padding: "4px 0" },
      ".cm-gutters": { backgroundColor: "var(--review-page)", color: "var(--review-muted)", border: "none" },
      ".cm-scroller": { overflow: "auto", fontFamily: "Consolas, 'Liberation Mono', monospace", lineHeight: "1.6" },
    }, { dark }),
  ];
}
