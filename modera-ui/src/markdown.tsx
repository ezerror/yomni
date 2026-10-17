"use client";
import Markdown, { type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";

export type MarkdownComponents = Components;
export type MarkdownViewProps = Omit<Options, "remarkPlugins" | "skipHtml"> & {
  remarkPlugins?: Options["remarkPlugins"];
};

/** Shared Markdown baseline. Surfaces may customize actions and rich content. */
export function MarkdownView({ remarkPlugins, ...props }: MarkdownViewProps) {
  return Markdown({
    ...props,
    skipHtml: true,
    remarkPlugins: [remarkGfm, ...(remarkPlugins ?? [])],
  });
}
