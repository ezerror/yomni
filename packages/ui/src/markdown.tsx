"use client";
import Markdown, { type Components, type Options } from "react-markdown";
export { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeHighlight from "rehype-highlight";
import { MarkdownCode, MarkdownTable, type MarkdownCodeLabels } from "./markdown-elements.js";

export { MarkdownCode, MarkdownTable, codeText } from "./markdown-elements.js";
export type { MarkdownCodeLabels } from "./markdown-elements.js";

export type MarkdownComponents = Components;
export type MarkdownViewProps = Omit<Options, "remarkPlugins" | "skipHtml"> & {
  remarkPlugins?: Options["remarkPlugins"];
  copyCode?: (source: string) => Promise<void>;
  renderDiagram?: Parameters<typeof MarkdownCode>[0]["renderDiagram"];
  codeLabels?: MarkdownCodeLabels;
};

/** The conversation's Markdown pipeline, shared by host and plugin previews. */
export function MarkdownView({
  remarkPlugins,
  rehypePlugins,
  components,
  copyCode,
  renderDiagram,
  codeLabels,
  ...props
}: MarkdownViewProps) {
  return Markdown({
    ...props,
    skipHtml: true,
    components: {
      pre: ({ children }) => (
        <MarkdownCode copyCode={copyCode} renderDiagram={renderDiagram} labels={codeLabels}>
          {children}
        </MarkdownCode>
      ),
      table: MarkdownTable,
      ...components,
    },
    remarkPlugins: [remarkGfm, remarkMath, ...(remarkPlugins ?? [])],
    rehypePlugins: [
      [rehypeKatex, { throwOnError: false, trust: false }],
      [
        rehypeHighlight,
        { detect: false, ignoreMissing: true, plainText: ["mermaid"] },
      ],
      ...(rehypePlugins ?? []),
    ],
  });
}
